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
//   inbox: what waits on the user (inbox.js): the cards, and the user's answers to them
//   ledger: the board's contents (ledger.js): tasks, runners as the board draws them, decisions
//   runners: runners.js, for the window reading a runner's conversation
//   notes, claims: a project's notes and worktree rule (notes.js) and the claim table (claims.js), as the user sees and changes them
//   queue: the work that was put off (queue.js), as the user cancels it or runs it now
//   limits: limits.js, for the account readings the status bar shows
import { fault, text } from '../files.js';
import { ORCH_AGENTS, effective, orchConfig } from './settings.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// The built-in remote access plugin: what it sends is the user's own (index.js route).
const REMOTE = 'mooner-remote';

export function createOrchRoutes({ store, host, inbox, ledger: board, runners, reports, notes, claims, queue, limits }) {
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
    return { ...entry, config, rev: ledger.rev, roots, needs: entry.archivedAt ? 0 : await inbox.count(entry.id), active: ledger.tasks.filter(task => task.status === 'active').length,
      ...(state && { status: state.status, model: state.model ?? null, effort: state.effort ?? null }) };
  }
  // Nothing of ADE's own is opened for someone who never made an orchestrator: the home project comes with the first one.
  async function overview() {
    const list = await store.list();
    return { homeId: list.length ? (await host.home()).id : '', orchestrators: await Promise.all(list.map(describe)), settings: host.settings() };
  }

  return async function orchRoute(action, input, plugin) {
    if (plugin && plugin !== REMOTE) throw fault('FORBIDDEN', '플러그인은 이 작업을 할 수 없습니다.', 403);
    if (action === 'orch/state') return overview();
    if (action === 'orch/settings/set') { await host.setSettings(input.settings); return { settings: host.settings() }; }
    // A proposal for the dev folders (discover.js); nothing is saved until the window sends the confirmed list as a setting.
    if (action === 'orch/dev-folders') return { candidates: await host.devFolders() };
    if (action === 'orch/create') {
      const agent = input.agent === undefined ? host.settings().model.agent : input.agent;
      if (!ORCH_AGENTS.includes(agent)) throw fault('INVALID_INPUT', '오케스트레이터는 이 AI 에이전트로 만들 수 없습니다.');
      if (input.title !== undefined && typeof input.title !== 'string') throw fault('INVALID_INPUT', '이름이 올바르지 않습니다.');
      const entry = await store.create({ title: input.title, agent, config: orchConfig({ access: input.access, projects: input.projects }) });
      try { await chatOf(entry, object(input.defaults)); }
      catch (error) { await store.remove(entry.id).catch(() => {}); throw error; }
      host.changed();
      return describe(entry);
    }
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
      return { config, effective: effective(host.settings(), config) };
    }
    // What waits on the user: the runners' approvals as the chats hold them (answered with `chat/approve` and the runner's project), and the questions asked with ask_user.
    if (action === 'orch/inbox') return entry.archivedAt ? { id, approvals: [], asks: [] } : inbox.list(id);
    if (action === 'orch/ask/answer') return inbox.answer(id, text(input.ask, '질문 ID', 64), input.answer);
    if (action === 'orch/ask/dismiss') return inbox.dismiss(id, text(input.ask, '질문 ID', 64));
    if (action === 'orch/board') return board.board(id);
    // What is left to spend, as the orchestrator's `usage` tool reads it (the status bar of the mode shows it).
    if (action === 'orch/usage') return limits.usage(id, { fresh: input.fresh === true });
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
    if (action === 'orch/project/prefs') return notes.setPrefs(await projectOf(id, input.project), { worktree: input.worktree });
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
