// Files the Claude CLI keeps for itself in the chat's config dir: the plan file of Plan mode (`plans/<name>.md`) and its memory (`projects/<project>/memory/**.md`).
// The CLI allows both on its own. A chat's config dir links `plans` and `projects` to the real ones (claude-home.js), and the CLI's own path check can miss a file
// reached through such a link, so the request reaches the host as an ordinary Write card and the user is asked about a file that is not theirs.
// These tell the host a request is exactly that file. Pure apart from reading links, so node tests load it. Nothing else is ever answered for the user.
import { readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const OWN_FILE_TOOLS = ['Write', 'Edit', 'MultiEdit'];
const real = target => { try { return realpathSync(target); } catch { return null; } };
const folders = folder => [...new Set([folder, real(folder)].filter(Boolean))];
// A subscription account's folder and the sibling folders made for it (`<home>--<hash>`, claude-home.js claudeHomeFor): the CLI runs in whichever of them its chat was
// given, and a chat that took over a running CLI after a restart no longer knows which, so all of them count as that account's own.
export function accountFolders(home) {
  if (!home) return [];
  const base = path.basename(home), parent = path.dirname(home);
  let siblings = [];
  try { siblings = readdirSync(parent).filter(name => name.startsWith(`${base}--`)).map(name => path.join(parent, name)); } catch { /* no such folder yet */ }
  return [home, ...siblings];
}
export const plansFolders = configDir => folders(path.join(configDir, 'plans'));
export const projectsFolders = configDir => folders(path.join(configDir, 'projects'));

// The folder of the Markdown file a Write/Edit request is about (absolute); null for any other request.
function markdownTarget(event, cwd) {
  if (event?.kind !== 'approval' || event.phase !== 'request' || !OWN_FILE_TOOLS.includes(event.tool) || event.questions) return null;
  const file = event.input?.file_path;
  if (typeof file !== 'string' || !file || path.extname(file).toLowerCase() !== '.md') return null;
  const target = path.resolve(cwd, file);
  return path.dirname(target);
}
const within = (folder, root) => { const rest = path.relative(root, folder); return rest === '' || (!rest.startsWith('..') && !path.isAbsolute(rest)); };

/** Plan mode's plan file: a Markdown file directly inside the plans folder (or the place it links to). */
export function isOwnPlanFile(event, cwd, plans) {
  const parent = markdownTarget(event, cwd);
  return parent !== null && plans.some(folder => parent === folder || real(parent) === folder);
}
/** The CLI's memory: a Markdown file in `<projects>/<project>/memory` or below it. */
export function isOwnMemoryFile(event, cwd, projects) {
  const parent = markdownTarget(event, cwd);
  if (parent === null) return false;
  return [parent, real(parent)].filter(Boolean).some(dir => projects.some(root => {
    if (!within(dir, root) || dir === root) return false;
    const parts = path.relative(root, dir).split(path.sep);
    return parts.length >= 2 && parts[1] === 'memory' && !parts.includes('..');
  }));
}
