// Where an orchestrator's runners may work (docs/ORCHESTRATOR.md). Manual access: only the projects the user gave it. Automatic access: those, and
// any folder inside the dev folders the user confirmed. Paths are compared as the real folders they are, so a link cannot lead outside.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fault } from '../files.js';

const inside = (child, parent) => { const relative = path.relative(parent, child); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
const real = target => fs.realpath(target).catch(() => null);

// -> the project's real folder, or a fault that tells the orchestrator what to do instead.
export async function projectFolder(requested, { settings, config }) {
  if (typeof requested !== 'string' || !path.isAbsolute(requested)) throw fault('INVALID_INPUT', '"project" must be the absolute path of a project folder.');
  const root = await real(requested);
  if (!root || !(await fs.stat(root).then(stat => stat.isDirectory(), () => false))) throw fault('NOT_FOUND', `There is no folder at ${requested}.`, 404);
  const listed = (await Promise.all(config.projects.map(real))).filter(Boolean);
  if (listed.includes(root)) return root;
  if (config.access === 'auto') {
    const folders = (await Promise.all(settings.devFolders.map(real))).filter(Boolean);
    if (folders.some(folder => folder !== root && inside(root, folder))) return root;
    throw fault('FORBIDDEN', 'That folder is outside the user\'s development folders. Work only in projects inside them.', 403);
  }
  throw fault('FORBIDDEN', 'That project is not one the user gave this orchestrator. Ask the user to add it; do not work there until they do.', 403);
}
