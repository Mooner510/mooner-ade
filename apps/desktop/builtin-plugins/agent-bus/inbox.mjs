// Where the text files that come with a message from another PC are put: <dataDir>/peer-inbox/<one folder per sending PC>/<time>/<file>.
// Only ADE writes here, never the sending PC: it names no path (`name` is cleaned down to a plain file name), the folder is private to the user (0700),
// a file is never overwritten, and what is older than a week is deleted. The receiving agent is told the path (bus.mjs formatMessage) and reads it under
// its own permission mode like any other file outside its project.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const KEEP_MS = 7 * 24 * 60 * 60_000;
// A plain, short file name: letters, digits, dot, dash, underscore and space; no leading dot, no path, no control characters.
export function safeName(name, index = 0) {
  const base = String(name ?? '').normalize('NFKC').replace(/[\\/]/g, '_').replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '').slice(0, 64);
  // Windows would not take these names as files.
  return base && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(base) ? base : `file-${index + 1}-${base}`.replace(/-$/, '.txt');
}
const stamp = at => new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

export function createInbox({ dir, now = Date.now }) {
  const root = path.join(dir, 'peer-inbox');
  // Deletes what is older than a week (by the folder's own time stamp, the name), and the sender folders left empty.
  function prune() {
    let senders = [];
    try { senders = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()); } catch { return; }
    for (const sender of senders) {
      const senderDir = path.join(root, sender.name);
      let batches = [];
      try { batches = fs.readdirSync(senderDir, { withFileTypes: true }).filter(entry => entry.isDirectory()); } catch { continue; }
      for (const batch of batches) {
        const at = Date.parse(batch.name.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z.*$/, '$1-$2-$3T$4:$5:$6Z'));
        if (Number.isFinite(at) && now() - at > KEEP_MS) fs.rmSync(path.join(senderDir, batch.name), { recursive: true, force: true });
      }
      try { if (!fs.readdirSync(senderDir).length) fs.rmdirSync(senderDir); } catch { /* in use or gone */ }
    }
  }
  return {
    root,
    prune,
    // `peer`: { id } from the connection. `files`: [{ name, text }] already checked by bus.mjs (count, size, text). → [{ name, path, size }]
    async save(peer, files) {
      prune();
      const sender = createHash('sha256').update(String(peer?.id ?? '')).digest('hex').slice(0, 16);
      const batch = path.join(root, sender, `${stamp(now())}-${createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 6)}`);
      fs.mkdirSync(batch, { recursive: true, mode: 0o700 });
      const seen = new Set();
      return files.map((file, index) => {
        let name = safeName(file.name, index);
        for (let n = 2; seen.has(name.toLowerCase()); n += 1) name = `${n}-${safeName(file.name, index)}`.slice(0, 64);
        seen.add(name.toLowerCase());
        const target = path.join(batch, name);
        // 'wx': never over an existing file. The text is UTF-8 as sent; the mode keeps it private.
        fs.writeFileSync(target, file.text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        return { name, path: target, size: Buffer.byteLength(file.text, 'utf8') };
      });
    }
  };
}
