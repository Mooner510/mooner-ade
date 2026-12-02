// Where the user keeps projects, found without asking a model (docs/ORCHESTRATOR.md): the folders the projects opened in ADE lie in, and the usual
// names under the home folder that hold Git repositories. The window shows the result as a proposal the first time the orchestration mode is
// used; what the user confirms becomes `settings.orchestration.devFolders`, and an automatic orchestrator looks for projects only inside those.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const USUAL = ['Documents/projects', 'Documents/Projects', 'Documents/GitHub', 'projects', 'Projects', 'dev', 'Developer', 'code', 'Code', 'workspace', 'Workspace', 'src', 'git', 'repos', 'work'];
const inside = (child, parent) => { const relative = path.relative(parent, child); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
const isDirectory = target => fs.stat(target).then(stat => stat.isDirectory(), () => false);
// How many of a folder's direct children are Git repositories (looking at the first 60 only: this is a hint, not a census).
async function repositories(folder) {
  const names = (await fs.readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).slice(0, 60);
  const found = await Promise.all(names.map(entry => fs.stat(path.join(folder, entry.name, '.git')).then(() => 1, () => 0)));
  return found.reduce((sum, value) => sum + value, 0);
}

// `recent`: the project folders ADE knows. Returns [{ path, projects }], the most used first, never the home folder itself or a folder inside another candidate.
export async function devFolderCandidates({ home = os.homedir(), recent = [], exclude = [], max = 8 } = {}) {
  const real = async target => fs.realpath(target).catch(() => null);
  const base = await real(home) ?? home, counts = new Map();
  const skip = folder => folder === base || folder === path.parse(folder).root || exclude.some(item => inside(folder, item));
  for (const root of recent) {
    const project = typeof root === 'string' && path.isAbsolute(root) ? await real(root) : null;
    if (!project) continue;
    const parent = path.dirname(project);
    if (!skip(parent)) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  for (const name of USUAL) {
    const folder = await real(path.join(base, name));
    if (!folder || counts.has(folder) || skip(folder) || !await isDirectory(folder)) continue;
    const found = await repositories(folder);
    if (found) counts.set(folder, found);
  }
  // A folder inside another candidate adds nothing: the outer one already covers it (and takes its count).
  const all = [...counts.keys()].sort((a, b) => a.length - b.length), kept = [];
  for (const folder of all) {
    const outer = kept.find(item => inside(folder, item.path));
    if (outer) outer.projects += counts.get(folder); else kept.push({ path: folder, projects: counts.get(folder) });
  }
  return kept.sort((a, b) => b.projects - a.projects || a.path.localeCompare(b.path)).slice(0, max);
}
