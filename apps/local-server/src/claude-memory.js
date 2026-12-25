import fs from 'node:fs/promises';
import path from 'node:path';
import { readClaudeSettingsLayers } from './claude-auto-compact.js';

// Where Claude Code keeps a chat's memory, named by its real path.
// A chat on a signed-in account runs in that account's folder, whose `projects` is a link to the real one (claude-home.js). The CLI then tells the model a memory
// folder behind that link, and a Bash command that writes there (`cat > "$M/note.md"`) is held by a safety check no mode or rule can answer: the link leads into
// `.claude`, "a sensitive file". The same command on the real path goes through the usual check of the chat's mode. (Write and Edit are answered in cli-own-files.js.)
// So such a chat gets `autoMemoryDirectory`, the very folder it already uses, without the link.

const real = target => fs.realpath(target).catch(() => null);

// The folder a project's memory is named after, as the CLI picks it (measured with 2.1.354, `memory_paths` of its init event): the nearest folder with a `.git`;
// for a linked worktree the repository it belongs to (a bare one: its own folder); for a submodule the submodule; outside git the folder itself.
async function memoryRoot(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const entry = path.join(dir, '.git'), stat = await fs.stat(entry).catch(() => null);
    if (stat?.isDirectory()) return dir;
    if (stat?.isFile()) {
      const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(entry, 'utf8'))?.[1];
      if (!gitDir) return null;
      const own = path.resolve(dir, gitDir), shared = await fs.readFile(path.join(own, 'commondir'), 'utf8').catch(() => null);
      if (shared === null) return dir;
      const common = await real(path.resolve(own, shared.trim()));
      return common && path.basename(common) === '.git' ? path.dirname(common) : common;
    }
    if (path.dirname(dir) === dir) return cwd;
  }
}

/** `{ autoMemoryDirectory }` for a chat whose account folder links to the real history; {} when nothing has to be said, or when the folder is not certain: a wrong one would look like lost memory. */
export async function claudeMemorySettings({ home, configDir, cwd, platform = process.platform }) {
  if (!home || !cwd) return {};
  const link = path.join(home, 'projects');
  if (!(await fs.lstat(link).catch(() => null))?.isSymbolicLink()) return {};
  const [projects, folder] = await Promise.all([real(link), real(cwd)]);
  const root = projects && folder && await memoryRoot(folder).catch(() => null);
  if (!root) return {};
  const name = root.normalize('NFC').replace(/[^a-zA-Z0-9]/g, '-');
  if (name.length > 200) return {}; // the CLI shortens such a name and adds a hash of its own
  // The user's own choice of folder stays.
  if ((await readClaudeSettingsLayers(configDir ?? home, cwd)).settings.autoMemoryDirectory !== undefined) return {};
  const autoMemoryDirectory = path.join(projects, name, 'memory');
  // The naming was not measured on Windows: there only a folder the CLI already made is named.
  if (platform === 'win32' && !(await fs.stat(autoMemoryDirectory).catch(() => null))?.isDirectory()) return {};
  return { autoMemoryDirectory };
}
