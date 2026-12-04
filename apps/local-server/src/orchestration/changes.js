// What a task changed (docs/ORCHESTRATOR.md "바뀐 것"): when a runner reports its task over (task_done), ADE marks the commits it made for it, from
// where it stood to its HEAD, so the board can show the changed files and their diff and whether they reached the main branch. Read only: merging is
// the user's request to the orchestrator, which a runner carries out under the project's own rules (a pull request where there is one).
import { execFile } from 'node:child_process';

const SHA = /^[0-9a-f]{7,64}$/;
export const CHANGES = { files: 300, diffBytes: 200_000 };
// `null` when git fails (exit status other than 0, a missing repository); stdout otherwise.
const git = (cwd, args, maxBuffer = 1 << 20) => new Promise(resolve => execFile('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 8000, maxBuffer }, (error, stdout) => resolve(error ? null : stdout)));
const isAncestor = async (cwd, older, newer) => (await git(cwd, ['merge-base', '--is-ancestor', older, newer])) !== null;

// The branch the user's work lands on: the remote's default, else main, master or develop where one exists.
export async function baseBranch(cwd) {
  const remote = (await git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim();
  if (remote) return remote.replace(/^origin\//, '');
  for (const name of ['main', 'master', 'develop']) if ((await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) !== null) return name;
  return null;
}

// Where a runner's work on a task starts and ends: `to` is the folder's HEAD, `from` the first of `since` (its HEAD when it last reported, the commit
// it started on) that HEAD still descends from, else where HEAD left the main branch. Null without a repository or a commit to start from.
export async function taskMark(folder, since = []) {
  const to = (await git(folder, ['rev-parse', 'HEAD']))?.trim();
  if (!to || !SHA.test(to)) return null;
  const branch = (await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim() || '';
  for (const sha of since) if (typeof sha === 'string' && SHA.test(sha) && (sha === to || await isAncestor(folder, sha, to))) return { branch, from: sha, to };
  const base = await baseBranch(folder), split = base && (await git(folder, ['merge-base', base, to]))?.trim();
  return split && SHA.test(split) ? { branch, from: split, to } : null;
}

// The commit a folder is on (a runner's start: where its own commits begin when it works in the shared folder).
export async function headOf(folder) { const sha = (await git(folder, ['rev-parse', 'HEAD']))?.trim(); return sha && SHA.test(sha) ? sha : null; }

// `git diff --numstat` lines: "added<TAB>deleted<TAB>path"; a binary file has "-" for both.
export function parseNumstat(text) {
  return String(text ?? '').split('\n').filter(Boolean).map(line => {
    const [add, del, ...rest] = line.split('\t'), file = rest.join('\t');
    return file ? { path: file, add: add === '-' ? null : Number(add) || 0, del: del === '-' ? null : Number(del) || 0 } : null;
  }).filter(Boolean);
}

// The files one mark changed, and whether its last commit is on the main branch already. `root`: the project folder (a runner's worktree shares its
// commits, and may be gone by now).
export async function changesOf(root, mark) {
  if (!SHA.test(mark?.from ?? '') || !SHA.test(mark?.to ?? '')) return null;
  const listed = await git(root, ['diff', '--numstat', '--no-renames', mark.from, mark.to]);
  if (listed === null) return { files: [], missing: true };
  const all = parseNumstat(listed), base = await baseBranch(root);
  return { files: all.slice(0, CHANGES.files), more: Math.max(0, all.length - CHANGES.files), add: all.reduce((sum, file) => sum + (file.add ?? 0), 0), del: all.reduce((sum, file) => sum + (file.del ?? 0), 0),
    base, merged: Boolean(base) && await isAncestor(root, mark.to, base) };
}

// One file's diff within a mark, cut at CHANGES.diffBytes.
export async function fileDiff(root, mark, file) {
  if (!SHA.test(mark?.from ?? '') || !SHA.test(mark?.to ?? '') || typeof file !== 'string' || !file || file.length > 1000) return null;
  const out = await git(root, ['diff', '--no-color', '--no-renames', '--no-ext-diff', mark.from, mark.to, '--', file], CHANGES.diffBytes * 4);
  if (out === null) return null;
  return out.length > CHANGES.diffBytes ? { text: out.slice(0, CHANGES.diffBytes), cut: true } : { text: out, cut: false };
}
