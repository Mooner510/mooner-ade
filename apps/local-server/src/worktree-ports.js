// A block of TCP ports per chat worktree (docs/CHAT_MODE_FEATURES.md §20): the worktree's dev servers read `ADE_PORT` (the first) and `ADE_PORT_COUNT`
// so two worktrees of one repository can run side by side. ADE only hands the numbers out; it never opens or forwards a port.
// One registry for the whole app (`<data>/worktree-ports.json`), so two projects never get the same block. The range sits below the ephemeral ranges the
// systems hand out on their own (Linux 32768+, macOS and Windows 49152+). A block is skipped while its first port answers a bind test (something already
// uses it), and a block whose worktree folder is gone is taken back the next time one is handed out.
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const PORT_RANGE = { start: 21000, end: 29999, size: 10 };

// Whether nothing listens on `port` of the loopback right now (a quick bind, closed at once).
export function portFree(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

const norm = value => { const resolved = path.resolve(value).replace(/[\\/]+$/, ''); return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved; };
// A folder by its real path while it exists (a data folder under a link, /var on macOS, must match what git reports when the worktree is removed).
const real = async folder => fs.realpath(folder).catch(() => path.resolve(folder));

// `file` null: not set up (tests of other modules, a server that never configured it): nothing is handed out.
export function createPortRegistry(options = {}) {
  let settings = { file: null, ...PORT_RANGE, isFree: portFree, exists: folder => fs.stat(folder).then(() => true, () => false), ...options };
  let chain = Promise.resolve();
  const serial = work => { const next = chain.catch(() => {}).then(work); chain = next; return next; };
  async function read() {
    try { const data = JSON.parse(await fs.readFile(settings.file, 'utf8')); return data?.blocks && typeof data.blocks === 'object' && !Array.isArray(data.blocks) ? data : { blocks: {} }; } catch { return { blocks: {} }; }
  }
  async function write(data) {
    await fs.mkdir(path.dirname(settings.file), { recursive: true });
    const tmp = `${settings.file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, settings.file); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  }
  return {
    configure(next) { settings = { ...settings, ...next }; },
    // The block of `owner` (a worktree folder): the one it has, else a new one. null when not set up or the range is full.
    allocate(owner) {
      if (!settings.file || typeof owner !== 'string' || !owner) return Promise.resolve(null);
      return serial(async () => {
        const data = await read(), { start, end, size } = settings, own = await real(owner);
        for (const [first, entry] of Object.entries(data.blocks)) if (typeof entry?.path === 'string' && norm(entry.path) === norm(own)) return { port: Number(first), count: size };
        let changed = false;
        for (const [first, entry] of Object.entries(data.blocks)) if (typeof entry?.path !== 'string' || !(await settings.exists(entry.path))) { delete data.blocks[first]; changed = true; }
        for (let first = start; first + size - 1 <= end; first += size) {
          if (data.blocks[first] || !(await settings.isFree(first))) continue;
          data.blocks[first] = { path: own, at: Date.now() };
          await write(data);
          return { port: first, count: size };
        }
        if (changed) await write(data);
        return null;
      });
    },
    release(owner) {
      if (!settings.file || typeof owner !== 'string' || !owner) return Promise.resolve(false);
      return serial(async () => {
        const data = await read(), own = norm(await real(owner));
        const mine = Object.keys(data.blocks).filter(first => typeof data.blocks[first]?.path === 'string' && [own, norm(owner)].includes(norm(data.blocks[first].path)));
        for (const first of mine) delete data.blocks[first];
        if (mine.length) await write(data);
        return mine.length > 0;
      });
    }
  };
}
// The app's registry: index.js points it at `<data>/worktree-ports.json` when the server starts.
export const worktreePorts = createPortRegistry();
