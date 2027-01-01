// `chat/worktree/*`: the screen's (and the agent bus') way to a chat's git worktree. Moving a chat in and out is the chat session's own work
// (chat.js); the git work is chat-worktree.js. Everything that changes a repository runs in the project's `mutation` queue, one at a time.
// A commit here exists only inside the merge flow ("원본으로 합치기"): the app still has no general stage/commit UI (git/stage, git/commit 404).
import { DEVICE } from './device-role.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { chatFolder } from './chat.js';
import { fault } from './files.js';
import { commitWorktree, conflictPrompt, detectWorktree, integrateBranches, listChatWorktrees, mergePreview, mergeWorktree, predictConflicts, readOwnWorktree, removeWorktree, samePath, unpushedCount, worktreeDiff, worktreeStatus, writeOwnWorktree } from './chat-worktree.js';
import { worktreeVerdict } from './orchestration/lifecycle.js';
import { setWorktreeDefault, worktreeDefault } from './worktree-setup.js';

// A refused merge is an answer, not a failure: the screen shows why and what to do (and the agent bus passes it on).
const BLOCKED = new Set(['MERGE_CONFLICT', 'ORIGIN_DIRTY', 'ORIGIN_BUSY', 'ORIGIN_DETACHED', 'ORIGIN_SAME_BRANCH', 'WORKTREE_DIRTY', 'WORKTREE_BUSY', 'WORKTREE_DETACHED', 'MERGE_FAILED']);
const by = input => input.by === 'agent' ? 'agent' : 'user';

function chatOf(project, input) {
  const chat = typeof input.id === 'string' ? project.chats.get(input.id) : null;
  if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
  return chat;
}
async function infoOf(chat) {
  const info = await chat.refreshWorktree();
  if (!info) throw fault('NO_WORKTREE', '이 채팅에는 worktree가 없습니다.', 409);
  return info;
}
// Chats that are closed keep their worktree in their folder (worktree.json); open ones say where they are now.
async function owners(project) {
  const list = [];
  for (const [id, chat] of project.chats) {
    if (['side', 'helper'].includes(chat.role?.())) continue; // it is there for the chat beside it, which is listed
    const info = chat.worktreeInfo?.(); if (info) list.push({ path: info.path, chatId: id, title: chat.state().chatTitle || '', open: true, inside: info.inside });
  }
  const root = path.join(project.directory, 'chat');
  for (const name of await fs.readdir(root).catch(() => [])) {
    if (project.chats.has(name)) continue;
    const own = await readOwnWorktree(path.join(root, name)); if (!own) continue;
    const meta = await fs.readFile(path.join(root, name, 'meta.json'), 'utf8').then(JSON.parse, () => ({}));
    list.push({ path: own.path, chatId: name, title: typeof meta.title === 'string' ? meta.title : '', open: false, inside: typeof meta.worktreePath === 'string' && samePath(meta.worktreePath, own.path) });
  }
  return list;
}
const repositories = project => [...new Map([project.root, ...(project.repositories ?? []).map(repo => repo.path)].map(item => [path.resolve(item).toLowerCase(), item])).values()];

// One chat's worktree in a few words, for the agent bus' list_peers (who works where, and how far along).
export function peerWorktree(chat) {
  const info = chat?.worktreeInfo?.();
  if (!info) return null;
  const status = info.status ?? {};
  return { branch: info.branch, path: info.path, origin: info.origin, originBranch: status.originBranch ?? '', inside: info.inside, managed: info.managed, ahead: status.ahead ?? 0, behind: status.behind ?? 0, dirty: status.dirty ?? 0, merged: status.merged === true, conflicted: status.conflicted?.length ?? 0 };
}

// An ended runner's own worktree (orchestration/lifecycle.js): removed with its branch when nothing in it would be lost, else left with the reason.
// The chat is opened only to move its conversation out of the worktree first (Claude's transcript follows it, so continuing it later works) and is
// closed again when it was not open before. `open()` opens the chat in `project`, `close()` closes it.
export async function tidyChatWorktree(project, chatId, { open, close }) {
  const root = chatFolder(project.directory, chatId), own = await readOwnWorktree(root);
  if (!own) return { none: true };
  const found = await detectWorktree(own.path).catch(() => null);
  if (!found || !samePath(found.path, own.path)) { await writeOwnWorktree(root, null); return { gone: true }; }
  const info = { ...found, base: found.base || own.base || '' }, status = await worktreeStatus(info);
  const verdict = worktreeVerdict(status, status.exists ? await unpushedCount(info, status.originHead) : 0);
  if (verdict.gone) { await writeOwnWorktree(root, null); return { gone: true }; }
  const branch = own.branch || found.branch;
  if (verdict.keep) return { kept: verdict.keep, path: own.path, branch };
  const wasOpen = project.chats.has(chatId);
  await open();
  try {
    const done = await chatWorktreeRoute('chat/worktree/remove', { id: chatId, deleteBranch: true, by: 'agent' }, project);
    return { removed: true, path: own.path, branch, branchDeleted: done.branchDeleted === true };
  } finally { if (!wasOpen) await close().catch(() => {}); }
}

export async function chatWorktreeRoute(action, input, project) {
  switch (action) {
    case 'chat/worktree/status': {
      if (input.forClose === true) {
        const chat = project.chats.get(input.id), cached = input.cached === true;
        const info = cached ? chat?.worktreeInfo() : null;
        if (info) return { info };
        if (cached || !chat) {
          // A saved pane, or a chat whose first Git refresh is still running, can answer from its ownership record.
          const root = chatFolder(project.directory, input.id), own = await readOwnWorktree(root);
          if (!own) return { info: null };
          if (cached && !(await fs.stat(own.path).then(stat => stat.isDirectory(), () => false))) return { info: null };
          const status = cached ? null : await worktreeStatus(own);
          const meta = await fs.readFile(path.join(root, 'meta.json'), 'utf8').then(JSON.parse, () => ({}));
          return { info: { ...own, branch: status?.branch ?? own.branch, managed: true, inside: typeof meta.worktreePath === 'string' && samePath(meta.worktreePath, own.path), status }, closed: !chat };
        }
      }
      const chat = chatOf(project, input), info = await chat.refreshWorktree();
      return { info, ...(info && input.detail === true && { preview: await mergePreview(info, info.status) }) };
    }
    case 'chat/worktree/enter': { const chat = chatOf(project, input); return { info: await project.mutation(() => chat.enterWorktree()) }; }
    case 'chat/worktree/leave': { const chat = chatOf(project, input); return { info: await chat.leaveWorktree() }; }
    case 'chat/worktree/commit': {
      const chat = chatOf(project, input);
      return project.mutation(async () => {
        const info = await infoOf(chat), done = await commitWorktree(info, input.message);
        if (done.committed) await chat.noteWorktree({ phase: 'commit', branch: info.branch, commit: done.commit, subject: String(input.message).trim().split('\n')[0].slice(0, 200), by: by(input) });
        return { ...done, info: chat.worktreeInfo() };
      });
    }
    case 'chat/worktree/merge': {
      const chat = chatOf(project, input);
      return project.mutation(async () => {
        const info = await infoOf(chat);
        let committed = null;
        try {
          if (typeof input.message === 'string' && input.message.trim() && (await worktreeStatus(info)).dirty) {
            committed = await commitWorktree(info, input.message);
            if (committed.committed) await chat.noteWorktree({ phase: 'commit', branch: info.branch, commit: committed.commit, subject: input.message.trim().split('\n')[0].slice(0, 200), by: by(input) });
          }
          const result = await mergeWorktree(info);
          if (result.merged) await chat.noteWorktree({ phase: 'merge', branch: result.branch, into: result.into, commit: result.commit, fastForward: result.fastForward, commits: result.commits, by: by(input) });
          else await chat.refreshWorktree();
          return { ...result, committed, info: chat.worktreeInfo() };
        } catch (error) {
          if (!BLOCKED.has(error.code)) throw error;
          const info2 = await chat.refreshWorktree();
          const prompt = error.code === 'MERGE_CONFLICT' ? conflictPrompt({ originBranch: error.originBranch ?? info2?.status?.originBranch ?? '', files: error.files ?? [], branch: info.branch }) : '';
          return { merged: false, committed, blocked: { code: error.code, message: error.message, files: error.files ?? [], ...(prompt && { prompt }) }, info: info2 };
        }
      });
    }
    case 'chat/worktree/remove': {
      const chat = chatOf(project, input);
      return project.mutation(async () => {
        const info = await infoOf(chat);
        if (!info.managed) throw fault('AGENT_WORKTREE', '에이전트가 직접 만든 worktree는 에이전트에게 정리를 맡기세요(Claude: ExitWorktree).', 409);
        if (input.onlyIfClean === true) {
          const status = info.status;
          if (!status?.exists || !status.originHead || status.ahead || status.dirty || status.midMerge || status.conflicted?.length) {
            throw fault('WORKTREE_CHANGED', 'worktree를 해제할 수 없습니다. 현재 Git 상태를 확인해 주세요.', 409);
          }
        }
        if (input.discard === true && input.confirm !== info.branch) throw fault('INVALID_INPUT', '버릴 worktree의 브랜치 이름을 확인하세요.');
        // "합치지 않고 해제": what is not committed yet goes onto the branch first (the branch is kept), when the user wrote a message for it.
        if (input.discard !== true && (info.status?.dirty ?? 0) > 0 && typeof input.message === 'string' && input.message.trim()) {
          const done = await commitWorktree(info, input.message);
          if (done.committed) await chat.noteWorktree({ phase: 'commit', branch: info.branch, commit: done.commit, subject: input.message.trim().split('\n')[0].slice(0, 200), by: by(input) });
          info.status = (await chat.refreshWorktree())?.status ?? info.status;
        }
        if (input.discard !== true && (info.status?.dirty ?? 0) > 0) throw fault('WORKTREE_DIRTY', 'worktree에 커밋하지 않은 변경이 있습니다. 먼저 합치거나, 버리기를 고르세요.', 409);
        if (info.inside) await chat.leaveWorktree();
        // A side chat's idle process still stands in the folder, and Windows does not remove a folder something stands in.
        for (const side of chat.sides?.() ?? []) await project.chats.get(side.id)?.releaseAccount();
        const done = await removeWorktree(info, { deleteBranch: input.deleteBranch === true, discard: input.discard === true });
        const after = await chat.forgetWorktree({ path: info.path, branch: info.branch, branchDeleted: done.branchDeleted, discarded: input.discard === true, by: by(input) });
        return { ...done, info: after };
      });
    }
    case 'chat/worktree/diff': { const chat = chatOf(project, input); return worktreeDiff(await infoOf(chat), { file: input.file }); }
    // Whether a new chat of this project starts in a worktree (worktree-setup.js): read, or set with `value`. Window-only: not in the plugin contract.
    case 'chat/worktree/default': return { value: input.value === undefined ? await worktreeDefault(project.directory) : await setWorktreeDefault(project.directory, input.value) };
    case 'chat/worktree/list': return { items: await listChatWorktrees({ directory: project.directory, repos: repositories(project), owners: await owners(project) }) };
    // A worktree no open chat holds: one left behind by a chat that was forgotten, or a closed chat's (which then forgets it).
    case 'chat/worktree/cleanup': return project.mutation(async () => {
      const items = await listChatWorktrees({ directory: project.directory, repos: repositories(project), owners: await owners(project) });
      const item = items.find(entry => typeof input.path === 'string' && samePath(entry.path, input.path));
      if (!item) throw fault('NOT_FOUND', '정리할 worktree를 찾을 수 없습니다.', 404);
      if (item.open) throw fault('WORKTREE_IN_USE', '열려 있는 채팅의 worktree입니다. 그 채팅에서 해제하세요.', 409);
      if (item.inside) throw fault('WORKTREE_IN_USE', '닫힌 채팅이 이 worktree 안에서 쉬고 있습니다. 채팅을 다시 열어 worktree에서 나온 뒤 정리하세요.', 409);
      if (input.discard === true && input.confirm !== item.branch) throw fault('INVALID_INPUT', '버릴 worktree의 브랜치 이름을 확인하세요.');
      const done = await removeWorktree(item, { deleteBranch: input.deleteBranch === true, discard: input.discard === true });
      if (item.chatId) await writeOwnWorktree(path.join(project.directory, 'chat', item.chatId), null).catch(() => {});
      return done;
    });
    // Read-only: for each chat (all open chats with a worktree when none are named) whether it can be merged into its origin now and which files
    // would conflict, and which pairs of chats touch the same lines. A suggested order: the ones that conflict with nothing, smallest first.
    case 'chat/worktree/check': {
      const wanted = Array.isArray(input.ids) && input.ids.length ? input.ids.filter(item => typeof item === 'string').slice(0, 16) : [...project.chats.keys()];
      const rows = [];
      for (const id of wanted) {
        const chat = project.chats.get(id); if (!chat) continue;
        const info = await chat.refreshWorktree(); if (!info) continue;
        const status = info.status ?? await worktreeStatus(info);
        const conflicts = status.exists && status.behind && status.ahead ? await predictConflicts(info.origin, status.originHead, status.head).catch(() => []) : [];
        rows.push({ id, title: chat.state().chatTitle || '', agent: chat.agent, branch: info.branch, origin: info.origin, originBranch: status.originBranch ?? '', head: status.head ?? '', ahead: status.ahead ?? 0, behind: status.behind ?? 0, dirty: status.dirty ?? 0, merged: status.merged === true, conflicts,
          ready: Boolean(status.exists && status.ahead && !status.dirty && !conflicts.length && !status.midMerge && status.originBranch && !status.originDirty && !status.originBusy) });
      }
      const pairs = [];
      for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        if (!samePath(a.origin, b.origin) || !a.head || !b.head || !a.ahead || !b.ahead) continue;
        const files = await predictConflicts(a.origin, a.head, b.head).catch(() => []);
        if (files.length) pairs.push({ a: a.id, b: b.id, files });
      }
      const touchy = id => pairs.filter(pair => pair.a === id || pair.b === id).length;
      const order = rows.filter(row => row.ahead).sort((x, y) => (x.conflicts.length - y.conflicts.length) || (touchy(x.id) - touchy(y.id)) || (x.ahead - y.ahead)).map(row => row.id);
      return { chats: rows, pairs, order };
    }
    // Other chats' branches into this chat's worktree (the integrator), in the given order; the first conflict is left in this worktree for its agent.
    case 'chat/worktree/integrate': {
      const chat = chatOf(project, input);
      return project.mutation(async () => {
        const info = await infoOf(chat);
        if (!info.inside) throw fault('NO_WORKTREE', '통합하는 채팅이 자기 worktree 안에 있어야 합니다.', 409);
        const from = (Array.isArray(input.from) ? input.from : []).filter(item => typeof item === 'string' && item !== input.id).slice(0, 8);
        if (!from.length) throw fault('INVALID_INPUT', '합칠 채팅을 고르세요.');
        const branches = [], skipped = [];
        for (const id of from) {
          const other = project.chats.get(id), theirs = other ? await other.refreshWorktree() : null;
          if (!theirs?.branch) { skipped.push({ id, reason: 'no worktree' }); continue; }
          if (!samePath(theirs.origin, info.origin)) { skipped.push({ id, reason: 'another repository' }); continue; }
          branches.push(theirs.branch);
          if (theirs.status?.dirty) skipped.push({ id, reason: `uncommitted changes (${theirs.status.dirty}) are not included; ask that chat to commit first`, partial: true });
        }
        const result = branches.length ? await integrateBranches(info, branches) : { done: [], stopped: null };
        if (result.done.length || result.stopped) await chat.noteWorktree({ phase: 'integrate', branches: result.done.map(item => item.branch), ...(result.stopped && { stopped: result.stopped.branch }), by: by(input) });
        return { ...result, skipped, info: chat.worktreeInfo() };
      });
    }
    default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
  }
}

// The built-in agent bus may also use these (they are app-internal, not part of the plugin API contract: a plugin the user installed never gets
// them). `chat/peers` answers it in full: the contract's shape drops what the bus needs (the user's latest message for the "ADE verified" line,
// and each chat's worktree).
// The built-in ADE control plugin (apps/desktop/builtin-plugins/ade-control) runs the window's commands and changes settings for an agent (index.js).
// Both also ask who a scheduler node is (`sched/caller`, index.js): a workflow's `ade` nodes call their tools without a chat.
// The built-in scheduler plugin carries an agent's scheduler tools (docs/SCHEDULER.md); the server marks what it saves as the agent's. Every tool's
// action and fields are listed here (tests/scheduler-tools.test.mjs checks it): one left out fails as "not supported".
const BUILTIN = { 'ade-control': { 'chat/peers': 'scope', 'ui/command': 'command arg target title path line column model effort background', 'settings/get': '', 'settings/patch': 'settings', 'sched/caller': 'chatId key' }, 'agent-bus': { 'chat/peers': 'scope closed', 'chat/wake': 'id', 'chat/worktree/status': 'id detail', 'chat/worktree/diff': 'id file', 'chat/worktree/check': 'ids', 'chat/worktree/merge': 'id message by', 'chat/worktree/integrate': 'id from by', 'chat/worktree/list': '', 'sched/caller': 'chatId key' },
  scheduler: { 'sched/home': '', 'sched/list': '', 'sched/workflow/get': 'id', 'sched/workflow/upsert': 'workflow', 'sched/workflow/patch': 'id set', 'sched/workflow/delete': 'id', 'sched/run': 'id note issue input wait view lines grep context chars', 'sched/wait': 'id runId wait view lines grep context chars', 'sched/stop': 'id runId', 'sched/runs': 'id limit', 'sched/run-log': 'id runId node view lines grep context chars', 'sched/state': 'id', 'sched/state/clear': 'id key', 'sched/sessions': 'id', 'sched/session/reset': 'id tag', 'sched/procs': 'id', 'sched/proc/stop': 'id procId', 'sched/schedule/upsert': 'schedule resetCount', 'sched/schedule/delete': 'id', 'sched/cron/preview': 'cron zone count', 'sched/tools': 'root', 'sched/placement/upsert': 'placement', 'sched/placement/delete': 'id', 'sched/placement/reorder': 'where ids', 'sched/db/list': '', 'sched/db/get': 'id', 'sched/db/create': 'db', 'sched/db/update': 'id set moveTo', 'sched/db/delete': 'id', 'sched/db/view/upsert': 'db view', 'sched/db/view/delete': 'db id', 'sched/issue/find': 'db view filter search sort limit', 'sched/issue/get': 'db id', 'sched/issue/save': 'db issue', 'sched/issue/remove': 'db id', 'sched/issue/note': 'db id text', 'sched/issue/result': 'db id result', 'sched/issue/attach': 'db id paths', 'sched/issue/ask': 'db id text options input statusChange', 'sched/issue/ack': 'db id text', 'sched/draft/save': 'db issue draft channel title to subject body target', 'sched/draft/get': 'db issue id version', 'sched/draft/exec': 'db issue id confirm', 'sched/draft/remove': 'db issue id' },
  // The built-in orchestrator (docs/ORCHESTRATOR.md) only carries tool calls: which tools the calling chat has, and one call. The server decides both
  // from the chat's own record (index.js `orch/tools`, `orch/tool`).
  orchestrator: { 'orch/tools': 'self', 'orch/tool': 'self name args' },
  // `app/settings`: a device saves the general settings on the PC (index.js, ui-state.js deviceSettingsPatch). `app/state` stays read-only for it.
  // The settings shared with the CLIs, the GitHub repositories to clone and 새 작업 보내기 are the user's own screens too: the plugin lets only a device with control ask.
  [DEVICE]: { 'agent-settings/status': '', 'agent-settings/set': 'agent values', 'agent-settings/trust': 'server tool on', 'github/accounts': '', 'github/repos': 'account force',
    'task/picks': 'root', 'task/send': 'root agent model effort text', 'task/list': '', 'task/start': 'id', 'task/cancel': 'id', 'task/edit': 'id text', 'app/settings': 'settings', 'project/media': 'path start length fit info', 'wakatime/activity': 'kind path id' } };
// The request names a built-in may use, sorted. They are frozen by number, `hostContract` (tests/builtin-updates.test.mjs): a downloaded copy of a built-in
// (apps/desktop/src/builtin-updates.js) is only taken when its hostContract is one this app answers, so changing this list means a new number.
export const builtinRequests = plugin => Object.keys(BUILTIN[plugin] ?? {}).sort();
export function builtinWorkspaceRequest(plugin, action, input) {
  const fields = BUILTIN[plugin]?.[action];
  if (fields === undefined || !input || typeof input !== 'object') return null;
  return Object.fromEntries(['projectId', ...fields.split(' ').filter(Boolean)].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
}
