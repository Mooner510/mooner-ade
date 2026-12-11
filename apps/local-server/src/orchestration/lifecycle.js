// When a runner's work is over (runners.js). A runner that reported its work done and whose task is closed ends: it leaves the board, the runner
// list and the counts at once, its session and processes end, and its conversation stays on disk (runner_send continues it, runner_read and
// runner_search read it). Only a runner something still comes back to rests ("parked") instead:
//   pinned     its orchestrator keeps it for work that comes back to it (runner_set keep, or runner_close without archive)
//   task-open  its task is still open (it waits for the user's decision, a merge, someone else): the next step goes to it
//   planned    a task names it as the runner that takes it next (task_upsert next_runner)
//   queued     a runner_send waits in the queue for it
// A parked runner nobody goes back to still ends after the keep time (settings runners.keepDays).
//
// An ended runner's own git worktree (the one ADE made for its chat) is removed with it, unless it holds work that would be lost: uncommitted
// changes, a merge in progress, or commits that are neither pushed nor in the branch the repository has checked out. Such a worktree stays and the
// board names why (`worktreeKept`); it is looked at again every hour, so it goes once the work is pushed or merged.
export const OPEN_TASK = ['active', 'waiting'];
// A live runner that reported done and sat idle this long without being parked (its turn's end could not park it) is settled by the sweep.
export const IDLE_DONE_MS = 10 * 60_000;
// A worktree kept for work that would be lost is looked at again this often (the work may be pushed or merged since).
export const RECHECK_KEPT_MS = 3_600_000;

// Why a runner that has nothing to do now stays parked, or null when it ends.
export function keepReason(runner, { tasks = [], queued = [] } = {}) {
  if (runner.keep) return 'pinned';
  if (runner.adopted || runner.detached) return 'adopted';
  const task = runner.taskId ? tasks.find(item => item.id === runner.taskId) : null;
  if (task && OPEN_TASK.includes(task.status)) return 'task-open';
  if (tasks.some(item => item.nextRunner === runner.id && OPEN_TASK.includes(item.status))) return 'planned';
  if (queued.some(target => typeof target === 'string' && target.length >= 4 && runner.id.startsWith(target))) return 'queued';
  return null;
}

// What happens to an ended runner's worktree, from its status (chat-worktree.js worktreeStatus) and the number of its commits found on no remote
// and not in the repository's checked-out branch. { remove: true }, { gone: true } (the folder is no longer there), or { keep: '<why, for the user>' }.
export function worktreeVerdict(status, unpushed = 0) {
  if (!status?.exists) return { gone: true };
  if (status.midMerge || status.conflicted?.length) return { keep: '합치는 중인 작업이 있어 남겨 두었어요' };
  if (status.dirty) return { keep: `커밋하지 않은 변경 ${status.dirty}개가 있어 남겨 두었어요` };
  if (!Number.isFinite(unpushed)) return { keep: '커밋이 푸시됐는지 확인하지 못해 남겨 두었어요' };
  if (unpushed > 0) return { keep: `푸시도 병합도 안 된 커밋 ${unpushed}개가 있어 남겨 두었어요` };
  return { remove: true };
}
