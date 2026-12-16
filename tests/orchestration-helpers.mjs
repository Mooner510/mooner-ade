// A stand-in for the local server around the orchestration modules (docs/ORCHESTRATOR.md): the store, runners, what waits on the user, the board,
// project access, project notes, the claim table, the spending rules and the queue, wired as index.js wires them, with chats that only record what they get.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createRunners } from '../apps/local-server/src/orchestration/runners.js';
import { createStartGate } from '../apps/local-server/src/orchestration/start-gate.js';
import { createInbox } from '../apps/local-server/src/orchestration/inbox.js';
import { createLedger } from '../apps/local-server/src/orchestration/ledger.js';
import { createAccess, scopeOf, withinScope } from '../apps/local-server/src/orchestration/access.js';
import { createNotes } from '../apps/local-server/src/orchestration/notes.js';
import { createClaims } from '../apps/local-server/src/orchestration/claims.js';
import { createLimits } from '../apps/local-server/src/orchestration/limits.js';
import { createQueue } from '../apps/local-server/src/orchestration/queue.js';
import { createBlocked } from '../apps/local-server/src/orchestration/blocked.js';
import { createOrchRoutes } from '../apps/local-server/src/orchestration/routes.js';
import { orchestrationSettings, orchConfig } from '../apps/local-server/src/orchestration/settings.js';
import { callTool } from '../apps/local-server/src/orchestration/tools.js';
import { userTurnsOf } from '../apps/local-server/src/user-words.js';
import { formatMessage } from '../apps/desktop/builtin-plugins/agent-bus/bus.mjs';

// Folders: <root>/dev/{allowed,other,deep/inner} inside the dev folder (`inner` and `other` are Git repositories by their `.git`), <root>/outside beside it.
// `openReal(project, id, options, { onEvent })`: a measurement run (scripts/verify/orch-context-compare.mjs) opens real chat sessions instead of the rig's fake ones.
export async function orchRig(t, { access: mode = 'manual', maxActive = 4, git = () => null, contextMode, packInstructions = false, openReal = null, gateWaitMs = 30, gate = null, launch = 'wait' } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-rig-')));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })); // a write ADE started in the last moment of the test may still land in the folder
  const dev = path.join(root, 'dev'), allowed = path.join(dev, 'allowed'), other = path.join(dev, 'other'), inner = path.join(dev, 'deep', 'inner'), outside = path.join(root, 'outside'), data = path.join(root, 'data');
  for (const folder of [allowed, path.join(other, '.git'), path.join(inner, '.git'), outside, path.join(allowed, 'src')]) await fs.mkdir(folder, { recursive: true });
  let clock = 1_000_000, ids = 0;
  const tidied = [], tidyAnswer = new Map();
  const settings = orchestrationSettings({ devFolders: [dev], devFoldersSet: true, runners: { maxActive, keepDays: 7 }, ...(contextMode && { contextMode }) });
  const store = createOrchStore({ root: path.join(data, 'orchestration'), now: () => clock });
  const projects = new Map(), timers = [], changes = [], known = [];
  // Accounts and what their provider reports: `cli` is the CLI login (a plan), `k_1` an API key. A test sets a reading with `usage.set('claude:cli', {...})`.
  const accounts = Object.fromEntries(['claude', 'codex', 'cursor'].map(agent => [agent, { defaultId: 'cli', accounts: [{ id: 'cli', kind: 'cli', label: 'CLI 로그인' }, ...(agent === 'claude' ? [{ id: 'k_1', kind: 'key', label: '회사 키' }] : [])] }]));
  const usage = new Map(), usageReads = [], queueTimers = [];
  const fakeChat = (project, id, { agent = 'claude', defaults = {}, cwd } = {}) => {
    const events = []; let role = '', orch = '', adopted = false, status = 'idle', title = '', limit = null;
    const cost = { usd: 0 };
    const chat = { id, agent, sent: [], settings: {}, closed: null, busTag: () => `tag-${id}`, role: () => role, orch: () => orch, adopted: () => adopted, setRole: async (next, owner, options = {}) => { role = next ?? ''; orch = next ? owner : ''; adopted = next === 'runner' && options.adopted === true; }, asked: [], suggested: undefined, suggestOrch: value => { chat.suggested = value; }, dismissOrchSuggest: async () => { chat.dismissed = true; }, setWriteGuard: async roots => { chat.writeGuard = roots; }, setCompactWindow: async value => { chat.compactWindow = value; }, setIdleCompact: async value => { chat.idleCompact = value; }, setArtifact: async () => { chat.artifact = true; },
      cost, state: () => ({ status, costUsd: cost.usd, liveCostUsd: cost.live ?? 0, limit: limit && { cost: limit.cost, stop: limit.stop, now: { cost: cost.usd + (cost.live ?? 0) } }, model: defaults.model ?? null, effort: defaults.effort ?? null, permissionMode: defaults.permissionMode ?? 'default', cwd: chat.cwd ?? cwd ?? project.root, sessionId: 's1', chatTitle: title, ...(chat.contextTokens !== undefined && { contextTokens: chat.contextTokens }), ...(chat.cache !== undefined && { cache: chat.cache }), ...(chat.liveTasks && { liveTasks: chat.liveTasks }), addDirs: chat.settings.addDirs ?? [], capabilities: { steer: agent !== 'cursor', permissionModes: ['default', 'auto'] } }),
      storedEvents: () => events, replay: () => ({ state: chat.state(), approvals: [] }), recentUserInstructions: (limit = 3) => chat.asked.slice(-limit).reverse().map(item => typeof item === 'string' ? { text: item, at: clock } : item),
      // `asked` stands for what the user typed in the running turn; without it the turns are read from the events, as chat.js does.
      userTurns: () => chat.asked.length ? [{ at: 0, asked: false, said: chat.asked.map(item => typeof item === 'string' ? { text: item, at: 1 } : item) }] : userTurnsOf(events),
      rename: async name => { title = name; }, setLimit: async input => { if (input?.costMore != null) limit = { cost: Math.round((cost.usd + (cost.live ?? 0) + input.costMore) * 100) / 100, stop: null }; chat.limits = (chat.limits ?? 0) + 1; }, limitStop: rule => { limit.stop = rule; status = 'idle'; }, set: async change => { Object.assign(chat.settings, change); }, interrupt: async () => { status = 'idle'; chat.interrupted = (chat.interrupted ?? 0) + 1; },
      send: async (text, images, options = {}) => { chat.sent.push({ text, ...options }); },
      // ADE starts the orchestrator's next session itself (thin.js): the new session starts small, and the old conversation is cut by a divider.
      reset: async (options = {}) => { if (status !== 'idle') throw Object.assign(new Error('busy'), { code: 'CHAT_BUSY' }); (chat.resets ??= []).push(options); chat.contextTokens = 0; events.push({ kind: 'divider', reason: options.swap ? 'swap' : 'clear', at: clock }); },
      close: async options => { chat.closed = options; },
      // A turn that ends: what the agent said and how it ended (the event a chat sends to runners.onChatEvent).
      answer(text, result = 'success', account) { events.push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], seq: events.length + 1, at: clock }); events.push({ kind: 'result', status: result, costUsd: 0.5, ...(account && { account }), seq: events.length + 1, at: clock }); status = 'idle'; return events.at(-1); },
      work: () => { status = 'working'; }, rest: () => { status = 'idle'; },
      // A Claude chat takes the topic's context as the last part of its instructions (chat.js setPackPrompt); the rig's chats do only when asked to.
      ...(packInstructions && agent === 'claude' && { setPackPrompt: async text => { chat.packPrompt = text; }, tagIn: () => 'message' }) };
    project.chats.set(id, chat);
    return chat;
  };
  const openRealChat = async (project, id, options) => { const chat = await openReal(project, id, options, { onEvent: event => runners.onChatEvent(project.id, id, event) }); project.chats.set(id, chat); return chat; };
  const projectAt = folder => { const id = `p-${path.basename(folder)}`; if (!projects.has(id)) projects.set(id, { id, root: folder, directory: path.join(data, id), chats: new Map() }); return projects.get(id); };
  const home = { id: 'home', root: path.join(root, 'home'), chats: new Map() };
  projects.set('home', home);
  const chatAt = (projectId, chatId) => projects.get(projectId)?.chats.get(chatId);
  const member = (projectId, chatId) => { const chat = chatAt(projectId, chatId), role = chat?.role() ?? ''; return role ? { role, orchId: chat.orch() } : null; };
  const changed = events => changes.push(events ?? []);
  const orchChats = new Map();
  let inbox, ledger, access, notes, claims, limits, queue, blocked;
  const runners = createRunners({ store, launch, now: () => clock, gate: gate ?? createStartGate({ now: () => clock, config: { maxWaitMs: gateWaitMs, ttlMs: 300_000 } }), newId: () => { const n = ++ids; return n < 10 ? `runner-${n}`.padEnd(12, "0") : `runner-x${String(n).padStart(4, "0")}`; }, setTimer: (run, ms) => { const timer = { run, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer: timer => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
    host: { settings: () => settings, project: async folder => projectAt(folder), scratch: async orchId => { const folder = path.join(data, 'scratch', orchId); await fs.mkdir(folder, { recursive: true }); return folder; }, projectById: id => projects.get(id), chat: chatAt,
      openChat: async (project, id, options) => project.chats.get(id) ?? (openReal ? openRealChat(project, id, options) : fakeChat(project, id, options)),
      closeChat: async (project, id, options) => { const chat = project.chats.get(id); project.chats.delete(id); await chat?.close(options); },
      orchestratorChat: async orchId => orchChats.get(orchId), account: async (agent, id) => ({ account: id ?? 'cli', auth: id === 'k_1' ? 'key' : 'login' }), allow: (orchId, account) => limits.allow(orchId, account), events: async () => [], git: async folder => git(folder), message: formatMessage, changed,
      waiting: orchId => inbox.waiting(orchId), retired: (orchId, runnerId) => inbox.dropRunner(orchId, runnerId), findTask: (orchId, token) => ledger.find(orchId, token), addSteps: (orchId, taskId, list) => ledger.addSteps(orchId, taskId, list), linkTask: (orchId, taskId, runnerId, options) => ledger.link(orchId, taskId, runnerId, options), ledgerView: orchId => ledger.view(orchId),
      prefs: folder => notes.prefs(folder), excerpt: folder => notes.excerpt(folder), notesText: async folder => (await notes.get(folder)).notes, grant: (orchId, folder) => access.grant(orchId, folder), released: (orchId, runnerId) => claims.dropRunner(orchId, runnerId), claimCount: (orchId, runnerId) => claims.count(orchId, runnerId),
      reach: async orchId => { const scope = await scopeOf({ settings, config: await store.config(orchId) }); return [...scope.projects, ...scope.devFolders]; },
      createTask: (orchId, args, options) => ledger.upsert(orchId, args, options), stepsText: (orchId, taskId) => ledger.stepsText(orchId, taskId),
      enqueue: (orchId, job) => queue.waitForSlot(orchId, job), slotFreed: orchId => queue.slotFreed(orchId),
      // An ended runner's worktree (lifecycle.js): the rig records the call and answers what the test set (default: the chat had none).
      tidy: async runner => { tidied.push(runner.id); return tidyAnswer.get(runner.id) ?? { none: true }; },
      queuedFor: async orchId => (await queue.board(orchId)).filter(job => job.tool === 'runner_send' && job.status === 'waiting').map(job => job.target) } });
  ledger = createLedger({ store, now: () => clock, host: { noted: async (orchId, taskId) => runners.words.bind(orchId, [taskId], await runners.words.now(orchId)), runners: orchId => runners.brief(orchId), changed, released: (orchId, runnerId) => claims.dropRunner(orchId, runnerId), unmoved: (orchId, taskId) => blocked.unmoved(orchId, taskId), blocked: (orchId, taskId, before, extra) => blocked.sync(orchId, taskId, before, extra), mail: caller => runners.mailAtStep(caller), closeout: (caller, input, options) => runners.closeout(caller, input, options), topicOutcome: (orchId, topicId, line) => runners.topics.outcome(orchId, topicId, line),
    places: async (orchId, list) => { const config = await store.config(orchId), roots = [...new Set([...config.projects, ...list.map(item => item.root)])]; return { projects: await Promise.all(roots.map(async folder => ({ root: folder, listed: config.projects.includes(folder), worktree: (await notes.prefs(folder)).worktree, notes: await notes.size(folder) }))), claims: await claims.board(orchId, roots) }; },
    spending: async orchId => ({ stops: (await limits.view(orchId)).stops, queue: await queue.board(orchId) }),
    efficiency: async orchId => settings.contextMode === 'off' ? {} : { efficiency: await runners.efficiency(orchId).catch(() => undefined) },
    topicNames: orchId => runners.topics.list(orchId) } });
  inbox = createInbox({ store, now: () => clock, host: { chat: chatAt, orchestratorChat: async orchId => orchChats.get(orchId), runnerChat: (orchId, runnerId) => runners.chatOf(orchId, runnerId), member, openChats: () => [...projects.values()].filter(project => !project.internal && project.id !== 'home').flatMap(project => [...project.chats.values()].map(chat => ({ projectId: project.id, root: project.root, chat }))), adopt: (orchId, ask) => route('orch/promote', { projectId: ask.projectId, chatId: ask.chatId, orchId }), grant: (orchId, folder) => access.grant(orchId, folder), settled: (orchId, ask) => blocked.settled(orchId, ask), changed } });
  access = createAccess({ store, host: { settings: () => settings, known: () => known, reserved: () => [data], ask: (orchId, request) => inbox.request(orchId, request), about: async folder => ({ worktree: (await notes.prefs(folder)).worktree, notes: await notes.size(folder) }), changed } });
  notes = createNotes({ root: path.join(data, 'orchestration', 'projects'), store, now: () => clock, host: { folder: (orchId, requested) => access.folder(orchId, requested), changed } });
  claims = createClaims({ root: path.join(data, 'orchestration'), store, now: () => clock, host: { chat: chatAt, member,
    allowed: async (orchId, runner, folder) => withinScope(folder, { settings, config: await store.config(orchId) }, [runner.root, runner.cwd, ...(chatAt(runner.projectId, runner.chatId)?.state().addDirs ?? [])]),
    note: (orchId, key, line) => runners.waker.note(orchId, key, line), changed } });
  const note = (orchId, key, line) => runners.waker.note(orchId, key, line);
  const readUsage = async (agent, account, options = {}) => { usageReads.push({ agent, account, force: options.force === true }); return usage.get(`${agent}:${account}`) ?? { windows: [] }; };
  limits = createLimits({ store, now: () => clock, host: { settings: () => settings, accounts: () => accounts, usage: readUsage, chat: chatAt, orchestratorCost: async orchId => orchChats.get(orchId)?.state().costUsd ?? 0, note, changed } });
  // The queue's own timers are kept apart: a test looks at what was armed and runs the queue's check itself.
  const queueOptions = { root: path.join(data, 'orchestration'), store, now: () => clock, newId: () => `job-${++ids}`.padEnd(10, '0'), setTimer: (run, ms) => { const timer = { run, ms, unref() {} }; queueTimers.push(timer); return timer; }, clearTimer: timer => { const at = queueTimers.indexOf(timer); if (at >= 0) queueTimers.splice(at, 1); },
    host: { run: (orchId, tool, args, options) => tool === 'task_recheck' ? blocked.recheck(orchId, args) : tool === 'runner_start' ? runners.start(orchId, args, options) : runners.send(orchId, args, options), said: orchId => runners.words.now(orchId), rechecked: (orchId, taskId) => blocked.rechecked(orchId, taskId), check: (orchId, tool, args) => runners.precheck(orchId, tool, args), usage: readUsage, defaultAccount: agent => accounts[agent].defaultId, note, fold: (orchId, from, into) => ledger.fold(orchId, from, into), changed } };
  queue = createQueue(queueOptions);
  blocked = createBlocked({ store, inbox, queue, now: () => clock, host: { stopped: async orchId => (await limits.view(orchId)).stops.some(stop => stop.scope === 'all'), note, busy: orchId => runners.busy(orchId), orchBusy: async orchId => orchChats.get(orchId)?.state().status === 'working', changed } });
  const route = createOrchRoutes({ store, inbox, ledger, runners, reports: null, notes, claims, queue, blocked, host: { settings: () => settings, setSettings: async next => { Object.assign(settings, next); }, home: async () => home, openChat: async (owner, entry) => { if (!orchChats.has(entry.id)) { const made = fakeChat(home, entry.chatId, { agent: entry.agent }); await made.setRole('orchestrator', entry.id); orchChats.set(entry.id, made); } return orchChats.get(entry.id); }, closeChat: async () => {}, changed, projectById: id => projects.get(id), chat: chatAt, dropRunners: async id => { await runners.drop(id); await claims.dropOrch(id); await queue.dropOrch(id); }, devFolders: async () => [] } });

  // One orchestrator with its chat and the caller a tool call of it carries.
  async function orchestrator(title = '오케', options = {}) {
    const entry = await store.create({ title, agent: 'claude', config: orchConfig({ access: options.access ?? mode, projects: options.projects ?? [allowed] }) });
    const chat = fakeChat(home, entry.chatId, { agent: 'claude' });
    await chat.setRole('orchestrator', entry.id);
    orchChats.set(entry.id, chat);
    const caller = { projectId: 'home', chatId: entry.chatId, role: 'orchestrator', orch: entry.id };
    return { entry, chat, caller, call: (name, args = {}) => callTool(caller, name, args).then(answer => answer.value) };
  }
  const first = await orchestrator();
  // A tool call as one of an orchestrator's runners makes it.
  const runnerCall = async (orch, runnerId) => { const runner = (await store.ledger(orch.entry.id)).runners.find(item => item.id === runnerId); return (name, args = {}) => callTool({ projectId: runner.projectId, chatId: runnerId, role: 'runner', orch: orch.entry.id }, name, args).then(answer => answer.value); };
  const fire = async () => { for (const timer of timers.splice(0)) await timer.run(); await new Promise(resolve => setImmediate(resolve)); };
  const settled = () => new Promise(resolve => setTimeout(resolve, 120));
  // What a chat event sets off runs on its own: wait for its outcome instead of for a time.
  const until = async check => { for (let tries = 0; tries < 300 && !await check(); tries++) await new Promise(resolve => setTimeout(resolve, 10)); };
  return { tidied, tidyAnswer, root, dev, allowed, other, inner, outside, data, settings, store, runners, inbox, ledger, access, notes, claims, limits, queue, blocked, queueOptions, queueTimers, usage, usageReads, accounts, route, projects, projectAt, fakeChat, chatAt, known, changes, orchestrator, runnerCall, fire, settled, until, tick: ms => { clock += ms; }, now: () => clock, ...first };
}
