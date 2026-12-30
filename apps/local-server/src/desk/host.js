// What the desk (desk.js) and its bundles (bundle.js) use of the local server, and the window's requests to them (docs/DESK.md). Everything that touches a
// project, a chat or a folder is here; index.js only lends the pieces.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, text } from '../files.js';
import { detectWorktree, readOwnWorktree } from '../chat-worktree.js';
import { chatFolder } from '../chat.js';
import { createDesk } from './desk.js';
import { createBundles, commitText, conflictText, markedText, plainNote, workerNote } from './bundle.js';
import { digestChat, outcomeOf } from './digest.js';
import { createLive } from './live.js';
import { chooseProvider } from './provider.js';
import { createFromV1 } from './from-v1.js';
import { shownStatus } from '../mcp-call.js';

const NOW = Number.MAX_SAFE_INTEGER; // chat.replay(since): nothing of the conversation, only what is pending
const TRIES = { dirty: 1, conflict: 2 };
// The user's click, as their request; what it takes is read by the agent only.
export const prText = bundle => `끝난 작업 ${bundle.merged.length}건으로 PR을 만들어 줘`;
export const prNote = bundle => `\n\n---\n[MoonerADE 안내] 이 폴더는 모음 브랜치 ${bundle.branch}의 worktree이고, 사용자가 맡긴 작업들이 이미 합쳐져 있습니다. 합쳐진 상태에서 타입 검사와 관련 시험을 돌려 확인하고, 문제가 있으면 고쳐 커밋하세요. 그다음 푸시하고 ${bundle.baseBranch}로 PR 하나를 만드세요. 이 브랜치의 PR이 이미 있으면 새로 만들지 말고 푸시로 갱신하세요. 머지는 사용자가 말할 때만 합니다. 모인 작업:\n${bundle.merged.map(item => `- ${item.title}`).join('\n')}`;

// The user's folder changed the same lines: a chat in the bundle's folder brings the two together there, then the folder can take it in.
export const SETTLE = '끝난 작업이 내 폴더의 변경과 겹치는 부분을 정리해 줘';
export const settleNote = (bundle, branch) => `\n\n---\n[MoonerADE 안내] 이 폴더는 모음 브랜치 ${bundle.branch}의 worktree입니다. 사용자의 폴더(${bundle.origin})가 있는 브랜치 ${branch}를 여기에 merge하고, 양쪽의 의도를 모두 살려 충돌을 푼 뒤 관련 시험을 확인하고 커밋하세요. 사용자의 폴더는 직접 고치지 마세요. 푸시와 PR은 하지 않습니다. 답은 무엇을 어떻게 맞췄는지만 쉬운 말로 짧게 쓰고, 커밋 번호와 브랜치 이름은 쓰지 마세요.`;

// What the user wants every new chat to know, read by the agent only.
export const RULES_MAX = 4000;
export const rulesNote = (rules, alone) => rules ? `${alone ? '\n\n---\n[MoonerADE 안내] ' : '\n'}사용자가 모든 작업에 정한 규칙입니다. 이 작업에도 지키세요.\n${rules}` : '';

// Two projects of one folder name are told apart by the folder above.
export function named(list) {
  const base = root => path.basename(root) || root, count = new Map();
  for (const { root } of list) count.set(base(root), (count.get(base(root)) ?? 0) + 1);
  return list.map(item => ({ ...item, name: count.get(base(item.root)) > 1 ? `${path.basename(path.dirname(item.root))}/${base(item.root)}` : base(item.root) }));
}

// lent: projects (Map), recent() -> [{ root, openedAt }], openProject(root), openChat(project, input) (chat/open), inTab(project, chatId), full(starting), fresh(chat) (the settings a new chat starts with), startMode(agent) (the permission mode the user's settings give a new chat, or nothing), providers(project?) -> [{ agent, paid, read() }] what is installed and signed in, and how its plan's windows are read, started(info), tell({ needs, news, off }), dataRoot, readJson, writeJson,
//   v1() -> { store, runners, queue, rules, stopOrchestrators } what Orchestrator V1 keeps (from-v1.js)
export function createDeskHost({ lent, router, now = Date.now }) {
  const { projects, dataRoot, readJson } = lent, folder = path.join(dataRoot, 'desk'), writeJson = async (file, value) => { await fs.mkdir(folder, { recursive: true }); return lent.writeJson(file, value); }, bundleFile = path.join(folder, 'bundles.json'), rulesFile = path.join(folder, 'rules.json');
  const bundles = createBundles({ load: async () => { const data = await readJson(bundleFile, {}).catch(() => ({})); return data && typeof data === 'object' ? data : {}; }, save: data => writeJson(bundleFile, data) });
  let recent = [], told = null, on = false, rules = null;
  const rulesText = async () => rules ??= String((await readJson(rulesFile, {}).catch(() => ({})))?.text ?? '');
  const setRules = async value => { rules = value.replace(/\r\n?/g, '\n').trim().slice(0, RULES_MAX); await writeJson(rulesFile, { text: rules }); changed(); };
  const visible = () => [...projects.values()].filter(project => !project.internal && !project.headless);
  const refreshRecent = async () => { recent = (await lent.recent()).filter(item => typeof item?.root === 'string' && now() - (item.openedAt ?? 0) < 14 * 86_400_000).slice(0, 24); };
  const projectList = () => named([...new Map([...visible().map(project => project.root), ...recent.map(item => item.root)].map(root => [root, { root }])).values()]);
  const changed = () => { if (told) return; told = setTimeout(() => { told = null; lent.tell(on ? { needs: waiting(), news: desk.news() } : { needs: 0, news: false, off: true }); }, 150); told.unref?.(); };
  // The user's own chats: the ones in a tab, and the ones the desk opened (their tab comes with the window). A runner's or the scheduler's are not.
  const live = createLive(), own = new Set(), starting = new Set(), digests = new WeakMap(), shown = new Map();
  const mine = (project, chatId, chat) => !chat.role?.() && (own.has(chatId) || lent.inTab(project, chatId));
  // A conversation is read again only when it grew.
  function digestOf(chat) {
    const events = chat.storedEvents(), end = events.at(-1), known = digests.get(chat);
    if (known && known.length === events.length && known.end === end) return known.digest;
    const digest = digestChat(events); digests.set(chat, { length: events.length, end, digest }); return digest;
  }
  // How many things wait for the user's word (the number on the sidebar's row).
  function waiting() {
    let count = desk.open();
    for (const project of visible()) for (const [chatId, chat] of project.chats) if (shownStatus(chat.state()) === 'attention' && mine(project, chatId, chat)) count++;
    return count;
  }
  function chatList() {
    const names = new Map(projectList().map(project => [project.root, project.name])), list = [];
    for (const project of visible()) for (const [chatId, chat] of project.chats) {
      if (!mine(project, chatId, chat)) continue;
      const digest = digestOf(chat), state = chat.state();
      if (!digest.last.length) continue;
      list.push({ projectId: project.id, root: project.root, project: names.get(project.root), chatId, agent: chat.agent, model: state.model ?? null, effort: state.effort ?? null, use: useOf(state), title: state.chatTitle || '', working: chat.working(), asking: shownStatus(state) === 'attention', minutes: Math.max(0, Math.round((now() - digest.at) / 60_000)), ...digest });
    }
    return list.sort((a, b) => b.at - a.at);
  }
  // Asked for as soon as the user speaks, so it is known by the time their words are sorted. One that does not answer in time is not waited for: it counts with
  // what it said last, and its late answer is there for the next chat.
  const usage = new Map(); // agent -> the last windows read
  async function providers(project) {
    const list = await lent.providers(project);
    return Promise.all(list.map(async ({ agent, paid, read }) => {
      let timer;
      const reading = Promise.resolve().then(read).then(windows => { if (windows?.length) usage.set(agent, windows); }, () => {});
      await Promise.race([reading, new Promise(resolve => { timer = setTimeout(resolve, usage.has(agent) ? 1500 : 5000); })]).finally(() => clearTimeout(timer));
      return { agent, paid, windows: usage.get(agent) ?? [] };
    }));
  }
  // What the window shows of the plans, and where the next new chat goes.
  async function plans() {
    const list = await providers().catch(() => []);
    return { plans: list.map(({ agent, paid, windows }) => ({ agent, paid, windows })), next: chooseProvider(list, { now: now() }) };
  }
  // How full a chat's context is and what it has cost: the numbers of its own status line.
  const useOf = state => ({ contextTokens: state.contextTokens ?? null, contextWindow: state.contextWindow ?? null, autoCompact: state.autoCompact ?? null, costUsd: state.costUsd ?? null, liveCostUsd: state.liveCostUsd ?? 0, tokens: state.tokens ?? null });
  const commits = chat => chat.agent === 'claude';
  // What the chats that work say and do (live.js), by chat.
  function liveNow() {
    const chats = {};
    for (const project of visible()) for (const [chatId, chat] of project.chats) {
      const state = chat.state();
      if (!(chat.working() || state.status === 'attention') || !mine(project, chatId, chat)) continue;
      const todos = state.todos ?? [], step = todos.find(item => item.state === 'doing'), { say, doing } = live.of(`${project.id}\0${chatId}`);
      chats[chatId] = { say, doing: state.worktreeStarting ? '작업할 폴더를 준비하는 중' : doing || '시작하는 중', since: state.turnStartedAt ?? null, use: useOf(state), ...(todos.length > 0 && { steps: { done: todos.filter(item => item.state === 'done').length, total: todos.length, now: step?.text ?? '' } }) };
    }
    return { chats };
  }
  const host = {
    chats: chatList, projects: projectList, changed,
    full: () => lent.full([...starting].filter(chat => !chat.working()).length),
    outcome: (chat, since) => outcomeOf(chat.storedEvents(), since),
    chat: (projectId, chatId) => projects.get(projectId)?.chats.get(chatId) ?? null,
    async reopen(to) {
      const project = await lent.openProject(to.root);
      await lent.openChat(project, { id: to.chatId, agent: to.agent });
      own.add(to.chatId); if (!lent.inTab(project, to.chatId)) lent.started({ root: project.root, projectId: project.id, chatId: to.chatId, agent: to.agent, cwd: project.root });
      const chat = project.chats.get(to.chatId);
      if (!chat) throw fault('NOT_FOUND', '채팅을 다시 열지 못했습니다.', 404);
      return chat;
    },
    async start({ root, text: words, images, previews, at, note }) {
      const project = await lent.openProject(root), id = randomUUID(), bundle = at ? null : await bundles.ensure(project.root, project.directory).catch(error => { if (error?.code === 'NO_COMMITS') return null; throw error; });
      // In the bundle's own folder the work is git and a push: Claude does it where it is there, Codex's sandbox would stop it.
      const list = await providers(project).catch(() => []), git = at && list.find(item => item.agent === 'claude');
      const { agent, why } = git ? { agent: 'claude' } : chooseProvider(list, { text: words, now: now() });
      const mode = lent.startMode(agent); // as a new chat from the window: the user's own default, not a mode of the desk's
      await lent.openChat(project, { id, agent, ...(at && { path: at }), defaults: { worktree: Boolean(bundle), ...(mode && { permissionMode: mode }) } });
      const chat = project.chats.get(id);
      if (!chat) throw fault('NOT_FOUND', '채팅을 열지 못했습니다.', 404);
      own.add(id); starting.add(chat);
      const drop = async () => { own.delete(id); starting.delete(chat); project.chats.delete(id); await chat.close({ forget: true }).catch(() => {}); };
      let sent;
      const info = { root: project.root, projectId: project.id, chatId: id, agent: chat.agent, cwd: chat.cwd };
      try {
        lent.fresh(chat);
        if (bundle) await chat.setWorktreeBase(bundle.branch);
        // The start of an agent can take long (a worktree's setup command): a refusal in its first moments is the request's, one after that is on the chat.
        const told = note ?? (bundle ? workerNote(bundle.branch, commits(chat)) : plainNote), extra = told + rulesNote(await rulesText(), !told);
        sent = chat.send(words, images ?? [], { previews: previews ?? [], ...(extra && { prompt: words + extra }) });
      } catch (error) { await drop(); throw error; }
      const sending = (async () => {
        const early = await Promise.race([sent.then(() => null, error => error), new Promise(resolve => setTimeout(resolve, 2000, null).unref?.())]);
        starting.delete(chat);
        if (early) { await drop(); throw early; }
        sent.catch(() => {}); lent.started(info);
      })();
      return { projectId: info.projectId, root: info.root, chatId: id, agent: info.agent, ...(why && { why }), sending };
    },
    async landed(request) {
      const project = projects.get(request.to.projectId), chat = project?.chats.get(request.to.chatId);
      if (!chat) return null;
      // The chat's own record does not say which branch it started from; the one beside the worktree does.
      const own = await readOwnWorktree(chatFolder(project.directory, request.to.chatId)), info = own && await detectWorktree(own.path);
      if (!info) return null;
      const result = await bundles.take(project.root, project.directory, info, request.text.replace(/\s+/g, ' ').trim().slice(0, 80), { commit: !commits(chat) });
      if (result.state === 'none') return request.note?.state === 'merged' ? request.note : null;
      const tries = (request.note?.state === result.state ? request.note.tries : 0) ?? 0;
      if (TRIES[result.state] > tries) {
        if (result.state === 'conflict' && !commits(chat) && !result.open) await bundles.meet(info, result.branch);
        await chat.send(result.state === 'conflict' ? commits(chat) ? conflictText(result.branch, result.files) : markedText(result.files) : commitText(result.branch), [], { by: 'ade', steer: chat.working() });
        return { ...result, tries: tries + 1, telling: true };
      }
      return { ...result, tries };
    }
  };
  const desk = createDesk({ file: path.join(folder, 'desk.json'), imageDir: path.join(folder, 'images'), host, router, now });
  void desk.loaded.then(() => { for (const item of desk.raw()) if (item.to?.chatId) own.add(item.to.chatId); });

  // Every open question and approval of the user's chats, oldest first in sidebar order: answered with `chat/approve`, as in the chat itself.
  function needs() {
    const names = new Map(projectList().map(project => [project.root, project.name])), list = [];
    for (const project of visible()) for (const [chatId, chat] of project.chats) {
      if (chat.state().status !== 'attention' || !mine(project, chatId, chat)) continue;
      const { approvals = [], state = {} } = chat.replay(NOW), digest = digestOf(chat);
      for (const approval of approvals) list.push({ projectId: project.id, root: project.root, project: names.get(project.root), chatId, agent: chat.agent, model: state.model ?? null, effort: state.effort ?? null, title: state.chatTitle || digest.first, cwd: chat.cwd, permissionMode: state.permissionMode ?? '', modes: state.capabilities?.permissionModes ?? [], approval });
    }
    return list;
  }
  async function state() {
    const requests = await desk.list(), busy = new Set(requests.filter(item => ['waiting', 'working'].includes(item.state)).map(item => item.to?.chatId));
    const chats = chatList().filter(chat => chat.working || chat.asking || busy.has(chat.chatId) || chat.minutes < 24 * 60).slice(0, 30)
      .map(({ projectId, root, project, chatId, agent, model, effort, use, title, first, last, working, asking, minutes }) => ({ projectId, root, project, chatId, agent, model, effort, use, title: title || first.slice(0, 60), working, asking, minutes, doing: (last.at(-1) ?? '').slice(0, 160) }));
    return { requests, chats, needs: needs(), projects: projectList(), bundles: await bundles.list(), rules: await rulesText() };
  }
  const images = input => {
    const list = Array.isArray(input.images) ? input.images : [];
    if (!lent.validImages(list)) throw fault('INVALID_INPUT', '이미지를 확인하세요.');
    return { images: list.map(({ mime, data }) => ({ mime, data })), previews: lent.validPreviews(input.previews, list.length) };
  };
  // Only one of the two orchestrators is on (index.js setOrchOn): while V1 is, the desk sends nothing, looks at nothing and refuses every request but the one that
  // says what a switch would bring over. Its list stays, and what its chats did meanwhile is read when it is on again.
  async function setOn(value) {
    if (on === value) return;
    on = value;
    if (!on) { desk.pause(); live.clear(); changed(); return; }
    await desk.loaded; await refreshRecent();
    if (on) await desk.begin();
    changed();
  }
  let v1 = null;
  const fromV1 = () => v1 ??= createFromV1({ ...lent.v1(), now, host: {
    open: host.reopen,
    root: async folder => projectList().find(project => project.root === folder)?.root ?? (folder ? await lent.openProject(folder).then(project => project.root, () => '') : ''),
    working: chat => chat.working() || chat.state().status === 'attention', stopOrchestrators: () => lent.v1().stopOrchestrators()
  } });
  async function route(action, input) {
    if (action === 'desk/v1') return { on: !on, ...await fromV1().survey(await rulesText()) };
    if (!on) {
      if (action === 'desk/state') return { off: true };
      throw fault('DESK_OFF', '지금은 오케스트레이터 V1을 쓰고 있습니다. 설정의 오케스트레이터에서 V2로 전환하세요.', 409);
    }
    if (action === 'desk/v1/take') { await refreshRecent(); return fromV1().take(desk, { known: await rulesText(), keepRules: async added => setRules([await rulesText(), ...added.map(rule => `- ${rule}`)].filter(Boolean).join('\n')) }); }
    if (action === 'desk/rules') { if (typeof input.text !== 'string' || input.text.includes('\0') || input.text.length > RULES_MAX) throw fault('INVALID_INPUT', `${RULES_MAX.toLocaleString('ko-KR')}자까지 적을 수 있습니다.`); await setRules(input.text); return { text: rules }; }
    if (action === 'desk/live') return liveNow();
    if (action === 'desk/usage') return plans();
    if (action === 'desk/answer') return desk.answer(text(input.id, '요청 ID', 128));
    // A chat about to be read beside the conversation: one whose tab was closed is opened again.
    if (action === 'desk/view') {
      const chatId = text(input.chatId, '채팅 ID', 128), find = () => visible().find(project => project.chats.has(chatId) && mine(project, chatId, project.chats.get(chatId)));
      if (!find()) { const known = desk.raw().findLast(item => item.to?.chatId === chatId); if (!known) throw fault('NOT_FOUND', '채팅을 찾지 못했습니다.', 404); await host.reopen(known.to); }
      const project = find();
      if (!project) throw fault('NOT_FOUND', '채팅을 열지 못했습니다.', 404);
      return { projectId: project.id };
    }
    if (action === 'desk/state') { await refreshRecent(); if (input.warm === true) { router.warm(); void providers().catch(() => {}); } return state(); }
    if (action === 'desk/send') { if (!input.to?.chatId) void providers().catch(() => {}); await refreshRecent(); return desk.send({ text: input.text, to: input.to && typeof input.to === 'object' ? input.to : undefined, kind: input.kind, ...images(input) }); }
    if (action === 'desk/move') return desk.move(text(input.id, '요청 ID', 128), input.to);
    if (action === 'desk/now') return desk.now(text(input.id, '요청 ID', 128));
    if (action === 'desk/cancel') return desk.cancel(text(input.id, '요청 ID', 128));
    if (action === 'desk/land') return desk.land(text(input.id, '요청 ID', 128));
    if (action === 'desk/seen') { await desk.seen(Array.isArray(input.ids) ? input.ids.slice(0, 300) : []); return {}; }
    if (action === 'desk/clear') { await desk.clear(); return {}; }
    // One pull request of what the bundle took: a chat in the bundle's own folder makes it, asked in the user's name by their click.
    if (action === 'desk/bundle/pr') {
      const root = text(input.root, '프로젝트 경로', 4096), bundle = (await bundles.list())[root];
      if (!bundle?.merged.length) throw fault('NOT_FOUND', '끝난 작업이 없습니다.', 404);
      return desk.track({ text: prText(bundle), root, start: () => host.start({ root, text: prText(bundle), note: prNote(bundle), at: bundle.path }) });
    }
    // What is ready into the user's own folder, on their click.
    if (action === 'desk/bundle/bring') { const root = text(input.root, '프로젝트 경로', 4096), result = await bundles.bring(root); await desk.brought(root, result.branch); return { into: result.into, count: result.count }; }
    if (action === 'desk/bundle/settle') {
      const root = text(input.root, '프로젝트 경로', 4096), bundle = (await bundles.list())[root], branch = bundle && await bundles.checkedOut(root);
      if (!bundle?.merged.length || !branch) throw fault('NOT_FOUND', '정리할 결과가 없습니다.', 404);
      return desk.track({ text: SETTLE, root, start: () => host.start({ root, text: SETTLE, note: settleNote(bundle, branch), at: bundle.path }) });
    }
    if (action === 'desk/bundle/retire') { await bundles.retire(text(input.root, '프로젝트 경로', 4096)); changed(); return {}; }
    throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
  }
  return { route, desk, bundles, setOn, onChatEvent(projectId, chatId, event) { if (on) live.take(`${projectId}\0${chatId}`, event); desk.onChatEvent(projectId, chatId, event); },
    // A chat's state: only what the list shows of it (working, asking, its name) is told to the windows; a chat's every step is not.
    onChatState(chatId, state) { if (!on) return; desk.poke(); const mark = [state.status, state.chatTitle, state.model, state.effort].join('\0'); if (shown.get(chatId) === mark) return; shown.set(chatId, mark); changed(); },
    tick() { if (!on) return; desk.poke(); void desk.check().catch(error => console.warn(`오케스트레이터가 일하는 채팅을 확인하지 못했습니다: ${error.message}`)); }, stop: async () => { clearTimeout(told); await desk.stop(); } };
}
