// Where an orchestrator's runners may work (docs/ORCHESTRATOR.md, "프로젝트 접근"). Manual access: only the projects the user gave it; for another
// one it asks the user (project_request, a card). Automatic access: those, and any folder inside the dev folders the user confirmed; it adds such
// a project to its list itself (project_register). Paths are compared as the real folders they are, so a link cannot lead outside.
//   What ADE enforces: the folder a runner is started in and its extra folders. What an agent then does with a shell is not held back; a turn
//   that changed files elsewhere is noticed when it ends (claims.js).
//   host: what the local server lends this module
//     settings()                          the app-wide orchestration settings (the dev folders)
//     known()                             -> the project folders ADE knows (open and recent ones)
//     reserved()                          -> folders that are ADE's own and never a project
//     ask(orchId, { project, reason })    -> puts the request before the user as a card (inbox.js)
//     about(root)                         -> { worktree, notes } of a project: its worktree rule and how long its notes are (notes.js)
//     changed()                           tells the windows
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fault } from '../files.js';
import { LIMITS } from './settings.js';
import { defineTool } from './tools.js';

export const FIND = { results: 40, visited: 600, depth: 3 };
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'Library', 'Pods']);
export const inside = (child, parent) => { const relative = path.relative(parent, child); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
const real = target => fs.realpath(target).catch(() => null);
const isDirectory = target => fs.stat(target).then(stat => stat.isDirectory(), () => false);
const reals = async list => (await Promise.all(list.map(real))).filter(Boolean);

async function folderOf(requested, name = 'project') {
  if (typeof requested !== 'string' || !path.isAbsolute(requested) || requested.length > 1024 || requested.includes('\0')) throw fault('INVALID_INPUT', `"${name}" must be the absolute path of a folder.`);
  const root = await real(requested);
  if (!root || !await isDirectory(root)) throw fault('NOT_FOUND', `There is no folder at ${requested}.`, 404);
  return root;
}
// The orchestrator's reach as real folders: its projects, and (automatic access only) the dev folders.
export async function scopeOf({ settings, config }) {
  return { projects: await reals(config.projects), devFolders: config.access === 'auto' ? await reals(settings.devFolders) : [] };
}
const inDev = (root, scope) => scope.devFolders.some(folder => folder !== root && inside(root, folder));

// -> the project's real folder, or a fault that tells the orchestrator what to do instead.
export async function projectFolder(requested, { settings, config }) {
  const root = await folderOf(requested), scope = await scopeOf({ settings, config });
  if (scope.projects.includes(root)) return root;
  if (config.access === 'auto') {
    if (inDev(root, scope)) return root;
    throw fault('FORBIDDEN', 'That folder is outside the user\'s development folders. Work only in projects inside them, or ask the user for this one (project_request).', 403);
  }
  throw fault('FORBIDDEN', 'That project is not one the user gave this orchestrator. Ask the user to add it (project_request); do not work there until they do.', 403);
}
// A folder a runner may also write in (runner_start add_dirs): one of the projects or a folder inside one, or (automatic access) inside a dev folder.
export async function extraFolder(requested, { settings, config }) {
  const root = await folderOf(requested, 'add_dirs'), scope = await scopeOf({ settings, config });
  if (scope.projects.some(project => inside(root, project)) || inDev(root, scope)) return root;
  throw fault('FORBIDDEN', `${requested} is not inside a project you may use. A runner gets extra folders only inside your projects.`, 403);
}
// Whether a folder lies within what the orchestrator may use (a runner's turn changed files there, claims.js).
export async function withinScope(folder, { settings, config }, extra = []) {
  const root = await real(folder) ?? path.resolve(folder), scope = await scopeOf({ settings, config }), own = await reals(extra);
  return scope.projects.some(project => inside(root, project)) || inDev(root, scope) || own.some(place => inside(root, place));
}

// Git repositories (and, directly inside a dev folder, plain folders) whose name matches, found without a model. `visited` bounds the walk.
async function discover(folders, query, taken) {
  const found = [], budget = { left: FIND.visited }, wanted = query.toLowerCase();
  async function walk(folder, depth, top) {
    if (budget.left <= 0 || found.length >= FIND.results) return;
    const entries = (await fs.readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP.has(entry.name)).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (budget.left-- <= 0 || found.length >= FIND.results) return;
      const target = path.join(folder, entry.name), git = await fs.lstat(path.join(target, '.git')).then(() => true, () => false);
      if (git || depth === FIND.depth) {
        // A plain folder is offered only right under a dev folder: deeper down it is part of something, not a project.
        if ((git || top) && !taken.has(target) && (!wanted || entry.name.toLowerCase().includes(wanted))) found.push({ path: target, name: entry.name, git });
      } else {
        const before = found.length;
        await walk(target, depth + 1, false);
        if (top && found.length === before && !taken.has(target) && (!wanted || entry.name.toLowerCase().includes(wanted)) && found.length < FIND.results) found.push({ path: target, name: entry.name, git: false });
      }
    }
  }
  for (const folder of folders) await walk(folder, 1, true);
  return { found, cut: budget.left <= 0 || found.length >= FIND.results };
}

export function createAccess({ store, host }) {
  const need = async orchId => { const entry = await store.get(orchId); if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404); return { entry, config: await store.config(orchId) }; };
  // Never a project: the home folder, a drive's root, ADE's own folders.
  async function refuse(root) {
    const home = await real(os.homedir()), own = await reals(host.reserved?.() ?? []);
    if (root === home || root === path.parse(root).root || own.some(folder => inside(root, folder))) throw fault('FORBIDDEN', 'That folder cannot be a project (the home folder, a drive\'s root or a folder of ADE itself).', 403);
  }
  // The project joins the orchestrator's list; it is kept as the real folder.
  async function add(orchId, root) {
    const { config } = await need(orchId), listed = await reals(config.projects);
    if (listed.includes(root)) return false;
    if (config.projects.length >= LIMITS.projects) throw fault('PROJECT_LIMIT', `This orchestrator already has ${LIMITS.projects} projects. The user removes the ones it no longer needs.`, 409);
    await store.setConfig(orchId, { projects: [...config.projects, root] });
    host.changed();
    return true;
  }

  const api = {
    // projects_find: the orchestrator's projects, and what it could add (automatic: inside the dev folders; manual: the projects ADE knows, to ask for).
    async find(orchId, args) {
      const { config } = await need(orchId), settings = host.settings(), scope = await scopeOf({ settings, config });
      if (args.query !== undefined && (typeof args.query !== 'string' || args.query.length > 100)) throw fault('INVALID_INPUT', '"query" must be text of up to 100 characters.');
      const query = (args.query ?? '').trim(), wanted = query.toLowerCase(), match = folder => !wanted || path.basename(folder).toLowerCase().includes(wanted);
      const line = async folder => ({ path: folder, name: path.basename(folder), ...await host.about?.(folder) });
      const yours = await Promise.all(scope.projects.filter(match).map(line)), taken = new Set(scope.projects);
      if (config.access === 'auto') {
        const { found, cut } = await discover(scope.devFolders, query, taken);
        return { access: 'auto', yours, available: found, ...(cut && { cut: true }), devFolders: scope.devFolders,
          note: found.length ? 'What is "available" lies in the user\'s development folders: start a runner there (it joins your projects) or add it with project_register. Anything outside them needs the user (project_request).' : 'Nothing else matches inside the user\'s development folders. A folder outside them needs the user (project_request).' };
      }
      const known = (await reals(host.known?.() ?? [])).filter((folder, index, list) => list.indexOf(folder) === index && !taken.has(folder) && match(folder)).slice(0, FIND.results);
      return { access: 'manual', yours, requestable: known.map(folder => ({ path: folder, name: path.basename(folder) })),
        note: 'You may work only in "yours". What is "requestable" are projects the user has opened in ADE: ask for the one the request needs with project_request, and wait for the answer before any work there.' };
    },
    // project_register: automatic access only, inside the dev folders.
    async register(orchId, args) {
      const { config } = await need(orchId);
      if (config.access !== 'auto') throw fault('FORBIDDEN', 'This orchestrator has manual access: the user decides its projects. Ask with project_request.', 403);
      const root = await projectFolder(args.project, { settings: host.settings(), config });
      await refuse(root);
      return { project: root, added: await add(orchId, root) };
    },
    // project_request: a card for the user. The answer arrives later as their message.
    async request(orchId, args) {
      const { config } = await need(orchId), root = await folderOf(args.project);
      if (typeof args.reason !== 'string' || !args.reason.trim() || args.reason.length > 400) throw fault('INVALID_INPUT', '"reason" must say in a sentence or two why the request needs this project (up to 400 characters).');
      await refuse(root);
      const scope = await scopeOf({ settings: host.settings(), config });
      if (scope.projects.includes(root)) return { project: root, note: 'This project is already yours.' };
      if (inDev(root, scope)) return { project: root, added: await add(orchId, root), note: 'It lies in the user\'s development folders, which you may use: it is yours now, nothing was asked.' };
      const asked = await host.ask(orchId, { project: root, reason: args.reason.trim() });
      return { project: root, ask: asked.ask, note: 'The user sees the request as a card. Their answer arrives later as a message from the user: do not wait, poll or ask again, and start nothing in that project before they allowed it.' };
    },
    // The user allowed a requested project (inbox.js) or a runner is started in a folder of the dev folders (runners.js): it is listed from now on.
    grant: async (orchId, root) => { await refuse(root); return add(orchId, root); },
    // The project folder of a tool call that names one (notes.js).
    async folder(orchId, requested) { const { config } = await need(orchId); return projectFolder(requested, { settings: host.settings(), config }); }
  };

  const tool = (name, description, properties, required, run, annotations) => defineTool({ name, roles: ['orchestrator'], description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, ...(annotations && { annotations }), run: (caller, args) => run(caller.orch, args) });
  const project = { type: 'string', description: 'The absolute path of the project folder.' };
  tool('projects_find', 'The projects you may use ("yours", each with its worktree rule and how long its notes are), and what you could add: with automatic access the Git repositories and folders inside the user\'s development folders ("available"), with manual access the projects the user has opened in ADE ("requestable"). query: part of a folder name. Look here to turn a project the user names into its path.',
    { query: { type: 'string' } }, [], (orchId, args) => api.find(orchId, args), { readOnlyHint: true });
  tool('project_register', 'Automatic access only: add a project inside the user\'s development folders to your projects, so it shows on the board before a runner works there. Starting a runner in such a folder does the same.',
    { project }, ['project'], (orchId, args) => api.register(orchId, args));
  tool('project_request', 'Ask the user to let you use a project that is not yours (manual access: any project; automatic access: one outside the development folders). They see a card with the folder and your reason and answer there. It returns at once; the answer arrives later as the user\'s message. Ask once per project.',
    { project, reason: { type: 'string', description: 'Why the user\'s request needs this project, in a sentence or two.' } }, ['project', 'reason'], (orchId, args) => api.request(orchId, args));
  return api;
}
