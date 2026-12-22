// Frozen as Orchestrator V1 on 2026-12-21: bug fixes only, no new features (docs/plan/ORCH_REVIEW_20261221.md, docs/ORCHESTRATOR.md).
// The orchestration mode's requests from the window (docs/ORCHESTRATOR.md): the list of orchestrators, making one, its own settings. They are the
// user's own actions: the window's, and a remote device's (the phone and another PC's window reach the app through the built-in remote plugin,
// `mooner-remote`, whose list lets a device paired for viewing only read). Any other plugin's workspace session is refused: an agent never makes an
// orchestrator or widens what one may do. What an agent can do goes through the tools (tools.js) instead.
//   host: what the local server lends this module
//     settings()                        the app-wide defaults (settings.js orchestrationSettings)
//     setSettings(value)                -> saves them whole (a remote device, which keeps no app settings of its own); every window takes them
//     home()                            -> the internal project the orchestrators' own chats live in
//     openChat(home, entry, defaults)   -> the chat session of an orchestrator (opened once; its role is set here)
//     closeChat(home, entry, forget)    ends the session; `forget` also deletes the conversation
//     changed(events?)                  tells every window that the orchestration state changed
//     dropRunners(id)                   ends an orchestrator's runners (runners.js)
//     devFolders()                      -> [{ path, projects }], where the user seems to keep projects
//     media(opened, input)              -> a piece of an opened media file for a remote device (remote-media.js read)
//     spend({ chats, from })            -> [{ at, costUsd }] those chats spent turn by turn (usage-ledger.js spend)
//     projectById(id), chat(projectId, chatId)  a project and one of its chats (handing chats over, orch/promote)
//   inbox: what waits on the user (inbox.js): the cards, and the user's answers to them
//   ledger: the board's contents (ledger.js): tasks, runners as the board draws them, decisions
//   runners: runners.js, for the window reading a runner's conversation
//   notes, claims: a project's notes and worktree rule (notes.js) and the claim table (claims.js), as the user sees and changes them
//   queue: the work that was put off (queue.js), as the user cancels it or runs it now
//   limits: limits.js, for the account readings the status bar shows
//   rules: the user's standing rules (rules.js): the list with its history, the user's own edits, taking one change back
import { awaitsReview, markSeen, unreadOf } from './seen.js';
import path from 'node:path';
import { fault, text } from '../files.js';
import { noticeHead } from './wake.js';
import { proposal, describeOrchestrators } from './suggest.js';
import { ORCH_AGENTS, effective, orchConfig } from './settings.js';
import { pick, reviewed } from './ledger.js';
import { changesOf, fileDiff } from './changes.js';
import { createTopicView } from './topic-view.js';
import { defineTool } from './tools.js';
import { boardCardsTool } from './board-cards.js';
import { hourlySpend, SPEND_WEEK } from './spend.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// The built-in remote access plugin: what it sends is the user's own (index.js route).
const REMOTE = 'mooner-remote';

// What the orchestrator reads when the user hands it chats: each one with what the user asked of it and where it stands, and what to do now.
const clipLine = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
function handover(tag, root, adopted) {
  const lines = adopted.map(item => `- runner ${item.runner.slice(0, 8)} "${item.title}" (${item.working ? 'working now' : item.answered ? 'idle, its last request answered: ADE put its task on the board as done' : 'idle'}), task ${item.task}. What the user asked in it, oldest first: ${item.requests.map((request, index) => `${index + 1}) ${clipLine(request.text, 160)} [${request.state}]`).join(' ') || 'nothing yet'}`);
  return [noticeHead(tag), `The user handed you ${adopted.length === 1 ? 'a chat' : `${adopted.length} chats`} of the project ${root}. ${adopted.length === 1 ? 'It goes' : 'They go'} on in the user's tabs as your runners, and ADE put a task for each on the board:`, ...lines,
    'Do not start their work again. Read what you need (runner_read), give each task its steps (task_upsert), and send more work to these runners as it comes. Answer in one short line what you will watch.'].join('\n');
}

export function createOrchRoutes({ store, host, inbox, ledger: board, runners, reports, notes, claims, queue, limits, rules, blocked }) {
  // The topics as the window reads them (topic-view.js): their records, one per topic. Nothing is edited here: the cleanup session writes the understanding, the user reads it.
  let topicViewOf = null;
  const topicView = () => topicViewOf ??= createTopicView({ store, topics: runners.topics });
  // The user raised the number of runners (a setting, or an orchestrator's own): the starts that wait for a place run now instead of at their next look,
  // which was ten minutes away (measured: two starts waited after the limit was raised until the orchestrator cancelled and started them again).
  // Nothing happens for an orchestrator with no waiting start, and one that still has no place leaves them waiting.
  const placesMayBeFree = async only => { try { for (const entry of only ? [{ id: only }] : await store.list()) await queue?.slotFreed?.(entry.id); } catch { /* the next look finds them */ } };
  // A project the window names for its notes: one of the orchestrator's own, or one its runners work in (the board lists exactly these).
  async function projectOf(id, requested) {
    const wanted = text(requested, '프로젝트 경로', 1024), config = await store.config(id), ledger = await store.ledger(id);
    if (!config.projects.includes(wanted) && !ledger.runners.some(item => item.root === wanted)) throw fault('NOT_FOUND', '이 오케스트레이터의 프로젝트가 아닙니다.', 404);
    return wanted;
  }
  // An orchestrator's chat is opened with it and stays open: it holds no process until a message is sent, and what it is told later
  // (a runner finished, a queued job is due) must find it.
  async function chatOf(entry, defaults) {
    const home = await host.home();
    return { home, chat: await host.openChat(home, entry, defaults) };
  }
  async function describe(entry) {
    const [config, ledger] = [await store.config(entry.id), await store.ledger(entry.id)];
    const state = entry.archivedAt ? null : (await chatOf(entry)).chat.state();
    // `roots`: the folders its runners work in, so a remote device may open one of them in the ADE mode (the remote plugin opens only folders the PC knows).
    const roots = [...new Set(ledger.runners.filter(item => item.state !== 'archived').map(item => item.root))];
    // `unread`: how many reports and finished tasks the user has not opened (seen.js); the reports count on the mode switch.
    const open = entry.archivedAt ? null : unreadOf(ledger, await store.seen(entry.id));
    return { ...entry, config, rev: ledger.rev, roots, needs: entry.archivedAt ? 0 : await inbox.count(entry.id), unread: { reports: open?.reports.length ?? 0, tasks: open?.tasks.length ?? 0 }, active: ledger.tasks.filter(task => task.status === 'active').length,
      ...(state && { status: state.status, model: state.model ?? null, effort: state.effort ?? null }) };
  }
  // Nothing of ADE's own is opened for someone who never made an orchestrator: the home project comes with the first one.
  async function overview() {
    const list = await store.list();
    return { homeId: list.length ? (await host.home()).id : '', orchestrators: await Promise.all(list.map(describe)), settings: host.settings() };
  }

  // The board as the window gets it. A task the orchestrator is still taking up (what the user said about it) is marked, so the window shows it in
  // progress, not as closed. An open task nothing moves, which its orchestrator left that way (blocked.js left), is marked `idle`: shown stopped, never in progress.
  async function shownBoard(id, entry) {
    const shown = await board.board(id), following = await inbox.following(id, shown.tasks), idle = entry.archivedAt ? new Set() : await Promise.resolve(blocked?.left(id)).catch(() => null) ?? new Set();
    return following.size || idle.size ? { ...shown, tasks: shown.tasks.map(task => following.has(task.id) ? { ...task, following: true } : idle.has(task.id) ? { ...task, idle: true } : task) } : shown;
  }
  const waitingOn = async (id, entry) => entry.archivedAt ? { id, approvals: [], asks: [], queued: 0 } : inbox.list(id);
  // The same board for an agent, card by card and why (board-cards.js).
  defineTool(boardCardsTool(async id => { const entry = await store.get(id); return { board: await shownBoard(id, entry), records: await topicView().records(id), inbox: await waitingOn(id, entry) }; }));

  return async function orchRoute(action, input, plugin) {
    if (plugin && plugin !== REMOTE) throw fault('FORBIDDEN', '플러그인은 이 작업을 할 수 없습니다.', 403);
    if (action === 'orch/state') return overview();
    if (action === 'orch/settings/set') { await host.setSettings(input.settings); placesMayBeFree(); return { settings: host.settings() }; }
    // A proposal for the dev folders (discover.js); nothing is saved until the window sends the confirmed list as a setting.
    if (action === 'orch/dev-folders') return { candidates: await host.devFolders() };
    if (action === 'orch/create') {
      const agent = input.agent === undefined ? host.settings().model.agent : input.agent;
      if (!ORCH_AGENTS.includes(agent)) throw fault('INVALID_INPUT', '오케스트레이터는 이 AI 에이전트로 만들 수 없습니다.');
      if (input.title !== undefined && typeof input.title !== 'string') throw fault('INVALID_INPUT', '이름이 올바르지 않습니다.');
      const entry = await store.create({ title: input.title, agent, config: orchConfig({ access: input.access ?? 'auto', projects: input.projects }) });
      try { await chatOf(entry, object(input.defaults)); }
      catch (error) { await store.remove(entry.id).catch(() => {}); throw error; }
      host.changed();
      return describe(entry);
    }
    // Handing chats over (docs/ORCHESTRATOR.md "채팅에서 넘기기"): the chat the user is in and the ones they ticked become runners of an orchestrator,
    // a new one for their project unless they picked one. The orchestrator is told by ADE what it now watches, with what the user asked of each.
    if (action === 'orch/promote') {
      const projectId = text(input.projectId, '프로젝트 ID', 128), chatId = text(input.chatId, '채팅 ID', 128), project = host.projectById(projectId);
      if (!project || !host.chat(projectId, chatId)) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      const attach = [...new Set((Array.isArray(input.attach) ? input.attach : []).filter(item => typeof item === 'string' && item && item !== chatId))].slice(0, 8);
      let entry = input.orchId === undefined ? null : await store.get(text(input.orchId, '오케스트레이터 ID', 64)), made = false;
      if (input.orchId !== undefined && (!entry || entry.archivedAt)) throw fault('NOT_FOUND', '오케스트레이터를 찾을 수 없습니다.', 404);
      if (!entry) {
        entry = await store.create({ title: path.basename(project.root), agent: host.settings().model.agent, config: orchConfig({ access: 'manual', projects: [project.root] }) });
        made = true;
        try { await chatOf(entry, {}); } catch (error) { await store.remove(entry.id).catch(() => {}); throw error; }
      }
      const adopted = [];
      for (const id of [chatId, ...attach]) {
        try { adopted.push(await runners.adopt(entry.id, { projectId, chatId: id })); }
        catch (error) { if (id !== chatId) continue; if (made) { await host.dropRunners?.(entry.id); await host.closeChat(await host.home(), entry, true).catch(() => {}); await store.remove(entry.id).catch(() => {}); } throw error; }
      }
      const { chat } = await chatOf(entry), working = ['working', 'attention'].includes(chat.state().status);
      await chat.send(handover(chat.busTag(), project.root, adopted), [], { by: 'ade', ...(working && { steer: true }) });
      host.changed();
      return { orchId: entry.id, made, runners: adopted.map(item => item.runner) };
    }
    if (action === 'orch/promote/preview') {
      const projectId = text(input.projectId, '프로젝트 ID', 128), project = host.projectById(projectId), chatId = text(input.chatId, '채팅 ID', 128);
      if (!project || !host.chat(projectId, chatId)) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      return proposal(project, chatId, await describeOrchestrators(store));
    }
    if (action === 'orch/detach') {
      const chat = host.chat(text(input.projectId, '프로젝트 ID', 128), text(input.chatId, '채팅 ID', 128));
      if (!chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      if (chat.role() !== 'runner' || !chat.adopted()) throw fault('INVALID_INPUT', '오케스트레이터에 넘긴 채팅이 아닙니다.', 409);
      return runners.detach(chat.orch(), input.chatId);
    }
    // The user's standing rules (rules.js), for every orchestrator: not an orchestrator's own, so no id. Only the user edits them, here: an orchestrator proposes
    // with its rule_propose tool and the user applies that from a card (orch/ask/answer).
    if (action === 'orch/rules') return rules.view();
    if (action === 'orch/rules/set') {
      if (!['add', 'edit', 'remove'].includes(input.op)) throw fault('INVALID_INPUT', '규칙 변경 종류가 올바르지 않습니다.');
      await rules.change({ op: input.op, ...(input.rule !== undefined && { rule: text(input.rule, '규칙 ID', 64) }), ...(input.text !== undefined && { text: typeof input.text === 'string' ? input.text : '' }) }, { by: 'user' });
      return rules.view();
    }
    if (action === 'orch/rules/revert') { await rules.revert(text(input.entry, '변경 ID', 64)); return rules.view(); }
    const id = text(input.id, '오케스트레이터 ID', 64), entry = await store.get(id);
    if (!entry) throw fault('NOT_FOUND', '오케스트레이터를 찾을 수 없습니다.', 404);
    if (action === 'orch/update') {
      const change = { ...(input.title !== undefined && { title: input.title }), ...(input.order !== undefined && { order: input.order }), ...(typeof input.archived === 'boolean' && { archived: input.archived }) };
      const next = await store.update(id, change);
      // Archived: the session ends, the conversation and the ledger stay. Restored: it is opened again by the next `orch/state`.
      if (next.archivedAt && !entry.archivedAt) await host.closeChat(await host.home(), next, false);
      host.changed();
      return describe(next);
    }
    if (action === 'orch/delete') {
      await host.dropRunners?.(id); // their sessions end and their conversations go with it
      await host.closeChat(await host.home(), entry, true);
      await store.remove(id);
      host.changed();
      return {};
    }
    if (action === 'orch/config/set') {
      const config = await store.setConfig(id, input.config);
      host.changed();
      if (input.config?.tasks !== undefined) void board.sweep().catch(() => {}); // a shorter keep time applies now, not at the next hourly look
      placesMayBeFree(id);
      return { config, effective: effective(host.settings(), config) };
    }
    // What waits on the user: the runners' approvals as the chats hold them (answered with `chat/approve` and the runner's project), and the questions asked with ask_user.
    if (action === 'orch/inbox') return waitingOn(id, entry);
    if (action === 'orch/ask/answer') return inbox.answer(id, text(input.ask, '질문 ID', 64), input.answer);
    if (action === 'orch/ask/dismiss') return inbox.dismiss(id, text(input.ask, '질문 ID', 64));
    if (action === 'orch/board') return shownBoard(id, entry);
    if (action === 'orch/task/follow') return inbox.follow(id, text(input.task, '작업 ID', 64));
    // The numbers behind the board's "효율" block, whole (the window exports them as JSON).
    if (action === 'orch/efficiency') return runners.efficiency(id, { fresh: true });
    if (action === 'orch/topics') return { topics: await topicView().records(id) };
    // The user opened reports or finished tasks (ids), or marks all of them (`unseen`: a finished task put back among the new ones): their marks go in every window and on the phone.
    if (action === 'orch/seen') {
      const ids = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, 500) : [];
      // A result the user checked by name (확인함, its answer) has its review step done: the step is the user's turn on the task, and this ends it.
      const checked = ids(input.tasks);
      let reviewedNow = false;
      if (checked.length && (await store.ledger(id)).tasks.some(task => checked.includes(task.id) && awaitsReview(task))) {
        await store.mutate(id, draft => { for (const task of draft.tasks) if (checked.includes(task.id) && reviewed(task)) { task.updatedAt = Date.now(); reviewedNow = true; } });
      }
      const ledger = await store.ledger(id);
      let changed = reviewedNow;
      const next = await store.updateSeen(id, before => {
        const after = markSeen(ledger, before, { reports: ids(input.reports), tasks: checked, unseen: ids(input.unseen), all: input.all === true });
        const differs = JSON.stringify(after) !== JSON.stringify(before);
        changed ||= differs;
        return differs ? after : before;
      });
      if (changed) host.changed();
      return { unread: unreadOf(ledger, next) };
    }
    // The user removes closed tasks for good (with their reports): the ones named, or all that are closed. An open task is refused.
    if (action === 'orch/task/remove') {
      const tasks = Array.isArray(input.tasks) ? input.tasks.filter(item => typeof item === 'string').slice(0, 500) : undefined;
      if (!tasks?.length && input.closed !== true) throw fault('INVALID_INPUT', '지울 작업(tasks) 또는 닫힌 작업 전체(closed)를 알려 주세요.');
      return board.remove(id, input.closed === true ? { all: true } : { tasks });
    }
    // What a task changed (changes.js): the files of each runner's commits for it and whether they are on the main branch; one file's diff.
    if (action === 'orch/task/changes' || action === 'orch/task/diff') {
      const task = pick((await store.ledger(id)).tasks, text(input.task, '작업 ID', 64), 'task'), marks = task.changes ?? [];
      if (action === 'orch/task/changes') return { task: task.id, changes: await Promise.all(marks.map(async mark => ({ runner: mark.runner, branch: mark.branch, ...(await changesOf(mark.root, mark) ?? { files: [], missing: true }) }))) };
      const mark = marks.find(item => item.runner === input.runner), diff = mark && await fileDiff(mark.root, mark, text(input.path, '파일 경로', 1000));
      if (!diff) throw fault('NOT_FOUND', '변경을 찾을 수 없습니다.', 404);
      return diff;
    }
    // What is left to spend, as the orchestrator's `usage` tool reads it (the status bar of the mode shows it).
    if (action === 'orch/usage') return limits.usage(id, { fresh: input.fresh === true });
    // What the orchestrator and its runners spent in the last hour and in a usual hour (the cost window; the usage ledger of this PC).
    if (action === 'orch/spend') {
      const ledger = await store.ledger(id), home = await host.home(), now = Date.now();
      const chats = [{ projectId: home.id, chatId: entry.chatId }, ...ledger.runners.map(runner => ({ projectId: runner.projectId, chatId: runner.chatId }))];
      return hourlySpend(host.spend ? await host.spend({ chats, from: now - SPEND_WEEK }) : [], now);
    }
    // The drawer that reads a runner's conversation opens it, and lets it go when it closes.
    if (action === 'orch/runner/view') return runners.view(id, text(input.runner, '러너 ID', 128));
    if (action === 'orch/runner/rest') return runners.rest(id, text(input.runner, '러너 ID', 128));
    // A report as the window draws it, and one side of a diff block (pictures and videos come over /orch-media).
    if (action === 'orch/report') return reports.read(id, text(input.report, '보고서 ID', 64));
    if (action === 'orch/report/text') return reports.text(id, text(input.report, '보고서 ID', 64), text(input.asset, '파일 이름', 64));
    // A picture or video of a report for a remote device, which cannot reach /orch-media: the same file, in pieces over the link (remote-media.js).
    if (action === 'orch/media') return host.media(await reports.media(id, text(input.report, '보고서 ID', 64), text(input.asset, '파일 이름', 64)), input);
    // A project's notes and its worktree rule, as the user reads and edits them; and a claim the user releases.
    if (action === 'orch/project') return notes.get(await projectOf(id, input.project));
    if (action === 'orch/project/notes') return notes.set(await projectOf(id, input.project), input.notes);
    if (action === 'orch/project/prefs') return notes.setPrefs(await projectOf(id, input.project), { worktree: input.worktree, contextMode: input.contextMode });
    if (action === 'orch/claim/release') {
      const claimId = text(input.claim, '선점 ID', 64), shown = (await board.board(id)).claims ?? [];
      if (!shown.some(item => item.id === claimId)) throw fault('NOT_FOUND', '선점을 찾을 수 없습니다.', 404);
      await claims.releaseById(claimId);
      return {};
    }
    // A job that waits (queue.js): the user cancels it or runs it now.
    if (action === 'orch/queue/cancel') return queue.cancelByUser(id, text(input.job, '예약 ID', 64));
    if (action === 'orch/queue/run') return queue.runByUser(id, text(input.job, '예약 ID', 64));
    throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
  };
}
