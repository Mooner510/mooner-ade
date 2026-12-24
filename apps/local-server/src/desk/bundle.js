// The bundle (docs/DESK.md "모음 브랜치"): one branch per project, in a worktree of its own, that takes the finished work of every chat the desk started. The
// user looks at one folder and opens one pull request instead of one per chat. A chat's branch goes in when its request is done and committed; a conflict is
// told to that chat, which knows what it changed, and never left in the bundle.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { copyIncluded, git, integrateBranches, mergeWorktree, predictConflicts, samePath, worktreeBase, worktreeRoot } from '../chat-worktree.js';
import { fault } from '../files.js';

const value = async (cwd, args) => { const result = await git(cwd, args, { ok: [0, 1, 128] }); return result.exitCode === 0 ? result.stdout.trim() : ''; };
const exists = folder => fs.stat(folder).then(info => info.isDirectory(), () => false);

// Read by the agent only, after the user's own words, in a chat the desk opened with a worktree of its own.
export const workerNote = branch => `\n\n---\n[MoonerADE 안내] 이 채팅은 위 요청 하나를 위해 열렸고, 이 worktree에서만 고칩니다. 끝나면 이 worktree의 브랜치에 커밋하세요(푸시와 PR은 사용자가 말할 때만). 커밋한 변경은 MoonerADE가 모음 브랜치 ${branch}에 합칩니다.\n답은 사용자가 바로 읽습니다. 사용자가 쓴 언어로, 무엇이 어떻게 달라졌는지와 확인한 결과만 쉬운 말로 짧게 쓰세요. 커밋했다는 말, 커밋 번호, 브랜치와 worktree, 긴 폴더 경로는 쓰지 마세요(화면에 따로 나옵니다). 묻는 말이면 답만 쓰고, 바꾼 파일이 없다는 말은 붙이지 마세요.`;
export const conflictText = (branch, files) => `[MoonerADE 안내] 이 worktree의 브랜치를 모음 브랜치 ${branch}에 합치려는데 다음 파일이 충돌합니다: ${files.slice(0, 20).join(', ')}. ${branch}를 이 worktree에 merge하고 양쪽의 의도를 모두 살려 충돌을 푼 뒤 커밋하세요. 그러면 MoonerADE가 다시 합칩니다.`;
export const commitText = branch => `[MoonerADE 안내] 커밋하지 않은 변경이 있어 모음 브랜치 ${branch}에 합치지 못했습니다. 방금 끝낸 일의 변경을 이 worktree의 브랜치에 커밋하세요. 일부러 남긴 변경이면 그 이유를 한 줄로 답하세요.`;

// What the user reads when their folder could not take the bundle in (mergeWorktree's faults speak of worktrees and origins).
function bringFault(error) {
  const files = (error.files ?? []).slice(0, 3).join(', '), more = (error.files?.length ?? 0) > 3 ? ` 외 ${error.files.length - 3}개` : '';
  const said = {
    ORIGIN_DIRTY: `내 폴더에 커밋하지 않은 변경이 있어 가져오지 않았습니다(${files}${more}). 커밋한 뒤 다시 누르세요.`,
    MERGE_CONFLICT: `내 폴더에서 바뀐 내용과 겹쳐 가져오지 않았습니다(${files}${more}).`,
    ORIGIN_BUSY: '내 폴더에서 merge나 rebase가 진행 중입니다. 끝낸 뒤 다시 누르세요.', ORIGIN_DETACHED: '내 폴더가 브랜치에 있지 않습니다. 브랜치를 체크아웃한 뒤 다시 누르세요.',
    WORKTREE_DIRTY: '모인 결과를 아직 정리하고 있습니다. 끝난 뒤 다시 누르세요.', WORKTREE_BUSY: '모인 결과를 아직 정리하고 있습니다. 끝난 뒤 다시 누르세요.'
  }[error.code] ?? (/untracked working tree files/.test(error.message) ? '내 폴더에 이름이 같은 새 파일이 있어 가져오지 않았습니다. 그 파일을 옮기거나 커밋한 뒤 다시 누르세요.' : '');
  return said ? fault(error.code, said, 409) : error;
}
const FILES_MAX = 60;
// The files between two commits, as the change card shows them (web turn-changes.ts TurnFile). NUL-separated: a Korean file name is not quoted then.
export async function changedFiles(cwd, from, to) {
  const diff = async form => (await git(cwd, ['diff', form, '-z', '--no-renames', '--no-textconv', '--no-ext-diff', from, to, '--'])).stdout.split('\0');
  const [names, numbers] = await Promise.all([diff('--name-status'), diff('--numstat')]), status = new Map();
  for (let i = 0; i + 1 < names.length; i += 2) status.set(names[i + 1], names[i][0]);
  const files = numbers.filter(Boolean).map(line => { const [add, del, ...rest] = line.split('\t'), file = rest.join('\t'); return { path: file, status: status.get(file) === 'A' || status.get(file) === 'D' ? status.get(file) : 'M', ...(add === '-' ? { binary: true } : { add: Number(add) || 0, del: Number(del) || 0 }) }; });
  return { from, to, files: files.slice(0, FILES_MAX), count: files.length, add: files.reduce((sum, file) => sum + (file.add ?? 0), 0), del: files.reduce((sum, file) => sum + (file.del ?? 0), 0) };
}

export function createBundles({ load, save, now = Date.now }) {
  // load() -> { [root]: { branch, path, origin, base, baseBranch, createdAt, merged: [{ branch, title, commits, at }], brought? } }
  //   merged: the finished work the user has not taken yet; brought: when their folder last took it in (`bring`), `merged` starts over then
  const making = new Map();
  const alive = async bundle => bundle && await exists(bundle.path) && await value(bundle.path, ['rev-parse', '--abbrev-ref', 'HEAD']) === bundle.branch;
  // Its work is in the branch new work starts from (the pull request was merged, or the user's folder took it in): the next work starts a new one.
  async function landed(bundle) {
    if (!bundle.merged.length && !bundle.brought) return false;
    const head = await value(bundle.path, ['rev-parse', 'HEAD']);
    // The remote's branch when there is one, as worktreeBase picks it: work that is only in the user's own branch would be missing from a new bundle.
    for (const ref of [`refs/remotes/origin/${bundle.baseBranch}`, `refs/heads/${bundle.baseBranch}`]) if (await value(bundle.origin, ['rev-parse', '--verify', '--quiet', ref])) return (await git(bundle.origin, ['merge-base', '--is-ancestor', head, ref], { ok: [0, 1, 128] })).exitCode === 0;
    return false;
  }
  const BUNDLE = /^ade\/bundle-/; // a chat that started from a bundle: only its work goes into one, never a branch the user made for something else
  async function make(root, directory) {
    const top = await value(root, ['rev-parse', '--show-toplevel']);
    if (!top) return null;
    const all = await load(), known = all[root], { base, baseBranch } = await worktreeBase(path.resolve(top), 'default');
    if (await alive(known) && !(await landed(known))) return known;
    const day = new Date(now()), branch = `ade/bundle-${String(day.getMonth() + 1).padStart(2, '0')}${String(day.getDate()).padStart(2, '0')}-${randomUUID().slice(0, 4)}`, folder = path.join(worktreeRoot(directory), branch.slice(4));
    await fs.mkdir(worktreeRoot(directory), { recursive: true });
    await git(top, ['worktree', 'add', '-b', branch, '--', folder, base]);
    await copyIncluded(path.resolve(top), folder).catch(() => {});
    const bundle = { branch, path: folder, origin: path.resolve(top), base, baseBranch, createdAt: now(), merged: [] };
    await save({ ...await load(), [root]: bundle });
    return bundle;
  }
  return {
    // The project's bundle, made when there is none; null when the folder is not a git repository with a commit.
    ensure(root, directory) {
      const next = (making.get(root) ?? Promise.resolve()).then(() => make(root, directory)); making.set(root, next.catch(() => {})); return next;
    },
    async list() { const out = {}; for (const [root, bundle] of Object.entries(await load())) if (await alive(bundle)) out[root] = { branch: bundle.branch, path: bundle.path, origin: bundle.origin, baseBranch: bundle.baseBranch, merged: bundle.merged }; return out; },
    // The branch the user's folder is on.
    checkedOut: async root => { const bundle = (await load())[root]; return bundle ? value(bundle.origin, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : ''; },
    // -> { state: 'none' | 'dirty' | 'conflict' | 'merged' | 'failed', … }
    async take(root, directory, info, title) {
      if (!info?.branch || !BUNDLE.test(info.baseBranch ?? '')) return { state: 'none' };
      const next = (making.get(root) ?? Promise.resolve()).then(async () => {
        let bundle = (await load())[root];
        // The user ended it while this chat still worked: its work starts the next one instead of getting lost.
        if (!(await alive(bundle))) bundle = await make(root, directory);
        if (!bundle || samePath(info.path, bundle.path)) return { state: 'none' };
        const dirty = (await git(info.path, ['--no-optional-locks', 'status', '--porcelain=v1'])).stdout.split('\n').filter(Boolean).length;
        const commits = Number(await value(info.path, ['rev-list', '--count', `${bundle.branch}..HEAD`])) || 0;
        if (dirty) return { state: 'dirty', branch: bundle.branch, files: dirty };
        if (!commits) return { state: 'none' };
        if (await landed(bundle)) bundle = await make(root, directory);
        const before = await value(bundle.path, ['rev-parse', 'HEAD']), files = await predictConflicts(bundle.path, before, await value(info.path, ['rev-parse', 'HEAD']));
        if (files.length) return { state: 'conflict', branch: bundle.branch, files };
        const { stopped } = await integrateBranches({ path: bundle.path, origin: bundle.origin }, [info.branch]);
        if (stopped) { if (await value(bundle.path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) await git(bundle.path, ['merge', '--abort'], { ok: [0, 128] }); return stopped.conflicts.length ? { state: 'conflict', branch: bundle.branch, files: stopped.conflicts } : { state: 'failed', branch: bundle.branch, text: stopped.message }; }
        const all = await load();
        await save({ ...all, [root]: { ...all[root], merged: [...all[root].merged, { branch: info.branch, title, commits, at: now() }].slice(-100) } });
        return { state: 'merged', branch: bundle.branch, commits, changes: await changedFiles(bundle.path, before, await value(bundle.path, ['rev-parse', 'HEAD'])).catch(() => null) };
      });
      making.set(root, next.catch(() => {})); return next;
    },
    // Into the folder the user works in, on the branch it has checked out: only on their click, and only when it goes in cleanly (mergeWorktree).
    async bring(root) {
      const next = (making.get(root) ?? Promise.resolve()).then(async () => {
        const bundle = (await load())[root];
        if (!(await alive(bundle)) || !bundle.merged.length) throw fault('NOT_FOUND', '가져올 결과가 없습니다.', 404);
        const result = await mergeWorktree({ path: bundle.path, origin: bundle.origin, branch: bundle.branch, base: bundle.base }).catch(error => { throw bringFault(error); });
        await save({ ...await load(), [root]: { ...bundle, merged: [], brought: now() } });
        return { branch: bundle.branch, into: result.into ?? result.status?.originBranch ?? '', count: bundle.merged.length };
      });
      making.set(root, next.catch(() => {})); return next;
    },
    // The user is done with it: the next work starts a new one. The branch and its folder stay (worktree management removes them).
    async retire(root) { const all = await load(); delete all[root]; await save(all); }
  };
}
