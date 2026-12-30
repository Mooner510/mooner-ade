// Runners (docs/ORCHESTRATOR.md): the chats an orchestrator starts in project folders. This module starts them, sends them work under ADE's verified
// header, reads and searches their conversations, parks and retires them, and tells the orchestrator when one ends a turn (wake.js). A runner is an
// ordinary chat of a real project that no tab shows; what marks it is the role in its own record and its line in the orchestrator's ledger.
//   host: what the local server lends this module
//     settings()                                   the app-wide orchestration settings
//     project(root)                                -> the open project of a folder (opened without a window when it is not open)
//     projectById(id)                              -> an open project or undefined
//     openChat(project, chatId, { cwd, agent, defaults })  -> the chat session (opened once)
//     chat(projectId, chatId)                      -> an open chat session or undefined
//     closeChat(project, chatId, { forget })       ends a session
//     orchestratorChat(orchId)                     -> the orchestrator's own chat session (opened when needed)
//     account(agent, id?)                          -> { account, auth } for a new chat (or a switch), or a fault; only accounts the user allowed for runners
//     accounts() / allowedAccount(agent, id)       -> the accounts ADE knows by agent, and whether the user allowed runners on one (named in the sign-in notice)
//     events(projectId, chatId)                    -> the stored events of a chat that is not open
//     git(folder)                                  -> the folder's repository state (orchestrator.js sharedGitState)
//     message({ from, to, text, relation, finish, standing }) -> the text ADE sends (agent-bus formatMessage)
//     standingRules()                              -> { rev, rules: [text] } the user's standing rules (rules.js), quoted to every runner
//     changed(events?)                             tells the windows
//     waiting(orchId)                              -> { own: [{ ask, question }], byRunner: Map(runner id -> question) }: what waits for the user's answer (inbox.js)
//     retired(orchId, runnerId)                    a runner ended (archived): what waited for it goes
//     tidy(runner)                                 -> an ended runner's own worktree removed or kept (chat-worktree-routes.js tidyChatWorktree)
//     queuedFor(orchId)                            -> the runner ids (or their starts) that a waiting runner_send of the queue is for
//     findTask(orchId, token) / linkTask(orchId, taskId, runnerId, { reopen })   a runner is put on a task of the board (ledger.js)
//     addSteps(orchId, taskId, steps, owner?)      more steps for the same work, below the task's old ones (runner_send / runner_start "steps")
//     createTask(orchId, { title, steps, status, summary }, { quiet }?) -> { task }: a new task (runner_start new_task, ledger.js upsert; quiet: no alert)
//     stepsText(orchId, taskId)                    -> the task's steps as the runner reads them, numbered for task_step ('' without steps)
//     ledgerView(orchId)                           -> { tasks, closed, decisions }: what an orchestrator reads back from its ledger
//     prefs(root) / excerpt(root)                  a project's worktree rule and the start of its notes (notes.js)
//     notesText(root)                              -> a project's notes in full (the base layer of a topic's context, topics.js)
//     grant(orchId, root)                          a project joins the orchestrator's list (access.js)
//     released(orchId, runnerId)                   a runner's session ended: what it claimed is free again (claims.js)
//     claimCount(orchId, runnerId)                 -> how many claims a runner holds
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fault } from '../files.js';
import { EFFORTS, chatOptions } from '../../../desktop/builtin-plugins/agent-options.mjs';
import { awaitsUser, chatGit, digestEvents, finishLine, finishPolicy, hasRemotes, judge, stallOf, transcriptTail } from '../orchestrator.js';
import { refreshUserToken, sharedPushLogin } from '../git-auth.js';
import { LIMITS, effective } from './settings.js';
import { extraFolder, projectFolder } from './access.js';
import { knowledgeLookup, knowledgeView, lookupLine, lookupQuery, lookupStatus, lookupView } from './knowledge.js';
// runner_start's project for work outside every project (host.scratch: <data>/orchestration/scratch/<orchestrator id>).
export const SCRATCH = 'scratch';
import { defineTool, toolsFor } from './tools.js';
import { createWaker, wakeText, WAKE } from './wake.js';
import { rulesNotice } from './rules.js';
import { IMPACT, MAIL, createMailbox, frame, impactOf } from './mailbox.js';
import { createWords } from './words.js';
import { TOPIC, createTopics, doneCount, lineOf } from './topics.js';
import { adviceOf } from './advice.js';
import { liveSubagents } from './subagents.js';
import { dropNext, leftNote, pick } from './ledger.js';
import { THIN, changesSince, primerText, sessionBase, swapDue } from './thin.js';
import { efficiencyOf, firstRequest, prefixOf } from './stats.js';
import { fitOverview } from './overview-fit.js';
import { createStartGate, gateKeyOf } from './start-gate.js';
import { IDLE_DONE_MS, OPEN_TASK, RECHECK_KEPT_MS, keepReason } from './lifecycle.js';
import { createLiveLines } from './live-line.js';
import { shownStatus } from '../mcp-call.js';

// The runner tools ADE serves, as the CLI receives them: an app update that changes one changes every runner's prefix (stats.js prefixOf).
const runnerToolsKey = () => JSON.stringify(toolsFor('runner'));
const AGENTS = ['claude', 'codex', 'grok'], HARD_LIMIT = 32, ADD_DIRS = 8; // runners of one orchestrator that hold a session, whatever the setting says
const COMPACTIONS = 20; // the last compactions kept with a runner
const SWAPS_KEPT = 5; // the last conversation swaps kept with a runner (its box on the task view lists them)
// Grok Build runs over ACP: no compact window, no extra folders, no message mid-turn, effort as a session option.
const acp = agent => agent === 'grok';
// Only Claude reports what a turn cost; the others report tokens (Grok Build, Codex). Their cost is unknown, not $0.
const costed = agent => agent === 'claude';
// compact_window as a tool takes it: tokens within the settings' range, or 0 for off.
const compactArg = (value, agent) => {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value !== 0 && (value < LIMITS.compactMin || value > LIMITS.compactMax))) throw fault('INVALID_INPUT', `"compact_window" must be 0 (auto compact off) or ${LIMITS.compactMin} to ${LIMITS.compactMax} tokens.`);
  if (value === 0 && agent === 'codex') throw fault('INVALID_INPUT', 'A codex runner cannot turn auto compact off. Give it a window instead.');
  return value;
};
// The token counts when any is above zero (a chat that was just opened reports zeros, which must not hide what the ledger kept).
const usedTokens = tokens => tokens && Object.values(tokens).some(value => value > 0) ? tokens : undefined;
const compactAt = (runner, state) => state?.autoCompact?.window ?? (runner.agent === 'codex' && runner.compactWindow > 0 && (!state?.contextWindow || runner.compactWindow < state.contextWindow) ? runner.compactWindow : undefined);
// How often a runner's conversation was started anew, the last time, and the last few (the board's runner box on the task view lists them).
const swapView = runner => runner?.swaps?.count ? { swaps: runner.swaps.count, lastSwap: { at: runner.swaps.at, ...(runner.swaps.tokens && { tokens: runner.swaps.tokens }) }, ...(runner.swaps.log?.length && { swapLog: runner.swaps.log }) } : {};
// What an orchestrator reads about a runner's compacting: its window, whether it is compacted while idle, and the last compaction.
const compactView = runner => ({ ...(runner?.compactWindow !== undefined && { compactWindow: runner.compactWindow === 0 ? 'off' : runner.compactWindow }), ...(typeof runner?.idleCompact === 'boolean' && { idleCompact: runner.idleCompact }),
  ...(runner?.compactions?.length && { compactions: runner.compactions.length, lastCompact: runner.compactions.at(-1) }), ...swapView(runner) });
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const clipEnd = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `…${flat.slice(1 - max)}` : flat; };
const str = (value, name, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw fault('INVALID_INPUT', `"${name}" must be text of 1 to ${max} characters.`); return value.trim(); };
// A strong model or a deep effort costs several times the default: the orchestrator says why (runner_start, runner_set "reason"), and the reason is kept.
// Fable costs more than opus: it needs the reason too, whatever the user's runner default is.
const COSTLY_MODEL = /(opus|fable|mythos)/i;
const costly = (agent, model, effort) => (agent === 'claude' && COSTLY_MODEL.test(String(model ?? ''))) || ['xhigh', 'max'].includes(effort);
// What costs more than the user's runner default (settings runnerModel): a stronger Claude model or a deeper effort than the one they set.
// Measured: with Haiku as the default the orchestrator still picked Sonnet for a small task, at several times the cost, without a word.
const MODEL_RANK = { haiku: 1, sonnet: 2, opus: 3, fable: 4 }, EFFORT_RANK = { none: 0, minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
const family = model => /(fable|opus|sonnet|haiku)/i.exec(String(model ?? ''))?.[1].toLowerCase();
export function aboveDefault(agent, args, base) {
  const out = [];
  if (agent === 'claude' && args.model !== undefined && base?.model) { const want = MODEL_RANK[family(args.model)], set = MODEL_RANK[family(base.model)]; if (want && set && want > set) out.push(`model ${args.model} (default ${base.model})`); }
  if (!acp(agent) && args.effort !== undefined && base?.effort && (EFFORT_RANK[args.effort] ?? 0) > (EFFORT_RANK[base.effort] ?? 0)) out.push(`effort ${args.effort} (default ${base.effort})`);
  return out;
}
// A runner's budget (docs/ORCHESTRATOR.md "사용량과 크레딧"): the dollars its work may cost from the moment it is given, counted as spentBy counts (turns that
// ended and the one in flight, subagents included). Spent, the chat's own cost limit (chat-limit.js) ends its running turn, and its orchestrator is told how
// much went and what it was doing, so whoever gave the work decides: more (runner_set budget_usd) or let it rest. A start and a resume of a runner that has
// none give it one by themselves, because nothing else stops a runner that fans out. A check-in more than a ceiling: the first look is the one that matters.
export const BUDGET = { start: 20, max: 10_000 };
// Said where the orchestrator reads that a runner spent its budget: the choice is its own, and a model that is not told what to weigh gives more by habit.
const BUDGET_HINT = ' This is the check you asked ADE for, not a failure. Read its last messages (runner_read) and compare what it has done with what you expected this work to cost: close to done, at about the pace you estimated, then give it a little more (runner_set budget_usd, then runner_send); far from that, slower than it should be, or costing what the task cannot be worth, leave it stopped and decide (a narrower task, a cheaper model, or one line to the user). Never raise it without having read what it did.';
// A runner that ended its turn does nothing until it is sent on, and its orchestrator is the only one who can: measured, a task sat for a long time with
// steps left because the notice said the turn ended and nothing more. So the notice names what is left and what to do, and a runner left idle with
// steps open is reminded of once (tick).
const openSteps = task => (task?.steps ?? []).filter(step => step.kind !== 'review' && (step.state === 'todo' || step.state === 'doing')).map(step => `"${clip(step.text, 60).replaceAll('"', "'")}"`);
const stepsLine = left => left.length ? ` Steps still open: ${left.slice(0, 3).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''}. A runner that ended its turn does nothing until you send it on: when what is left needs nothing from the user, send it on now (runner_send, within its budget) instead of only reporting; ask the user (ask_user) only for what only they can decide.` : '';
// A topic just made has no definition: the user's 내용 tab starts with it, and nothing else writes it.
const NEW_TOPIC = 'A new topic: write its one-line definition now (topic_write, version 0): "# <title>" and under it one line in the user\'s language saying what this work is for and what it should come to.';
// The topic's "## Done" grew past what the user reads at a glance (topics.js TOPIC.doneMerge): the orchestrator merges it.
const doneMergeLine = count => count > TOPIC.doneMerge ? ` Its topic's "## Done" has ${count} lines: merge the ones that say the same or are steps of one result into fewer lines that each say what is in place (topic_read, then topic_write).` : '';
// Steps a task closed with that nobody started (ledger.js report skips them): the orchestrator decides whether that work is still to do.
// A follow-up on a task that closed before, answered without task_done: what that result left unverified must not drop off the card unread (feedback #70).
const unsureLine = task => { const left = task.results?.at(-1)?.unverified ?? []; return left.length ? ` Its earlier result listed as not verified: ${left.map(item => `"${clip(item, 80).replaceAll('"', "'")}"`).join(', ')}. When you close it, give in "unverified" only what still holds, or [] when nothing does.` : ''; };
const unmarkedLine = task => { const left = (task?.steps ?? []).filter(step => step.unmarked && step.state === 'skipped').map(step => `"${clip(step.text, 60).replaceAll('"', "'")}"`); return left.length ? ` Its steps ${left.slice(0, 3).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''} were never started, so the board shows them skipped, not done: if that work is still to do, give it to a runner (runner_send task_id with steps); if it was done, there is nothing to do.` : ''; };
const TRAILING = new Set(['"', "'", ')', ']', '」', '』', ' ']);
const endsWithQuestion = text => { const flat = String(text ?? '').trim(); let end = flat.length; while (end > 0 && TRAILING.has(flat[end - 1])) end--; return flat[end - 1] === '?' || flat[end - 1] === '？'; };
const money = value => `$${(Math.round(value * 100) / 100).toFixed(2)}`;
const budgetArg = value => {
  if (value === undefined) return undefined;
  const usd = Math.round(Number(value) * 100) / 100;
  if (!(usd > 0 && usd <= BUDGET.max)) throw fault('INVALID_INPUT', `"budget_usd" is the dollars this work may cost from now on: more than 0 and at most ${BUDGET.max}.`);
  return usd;
};
// What a runner has cost so far: its ledger line is written when a turn ends, its chat knows the turns since and an estimate of the one in flight (subagents included).
export const spentBy = (runner, state) => Math.max(runner.costUsd ?? 0, Number(state?.costUsd) || 0) + (Number(state?.liveCostUsd) || 0);
// `base`: the user's runner default for this agent.
function reasonFor(agent, args, base) {
  const strong = costly(agent, args.model, args.effort), above = aboveDefault(agent, args, base);
  if (!strong && !above.length) return undefined;
  if (typeof args.reason !== 'string' || !args.reason.trim()) throw fault('INVALID_INPUT', strong
    ? `${args.model && COSTLY_MODEL.test(args.model) ? args.model : `effort ${args.effort}`} costs several times the default. Omit model and effort (the user's runner default) or pick a cheaper one; when the task really needs it, say why in "reason".`
    : `${above.join(' and ')} costs more than the user's runner default. Omit model and effort to use the default; when the task really needs more, say why in "reason".`);
  return clip(args.reason, 300);
}
// What a runner starts on: what its orchestrator named, else the user's runner default (settings runnerModel), never the last pick of the ADE mode.
const runnerPick = (agent, args, rules) => {
  const fallback = acp(agent) ? {} : rules.runnerModel?.[agent] ?? {};
  return chatOptions(agent, { model: args.model ?? (fallback.model || undefined), effort: args.effort ?? (acp(agent) ? undefined : fallback.effort) }, { acpEffort: true });
};
const CLOSED_TASK = ['done', 'failed', 'cancelled'];
// What a runner was last handed of its project's notes. A runner that goes on after a long time got them once, at its start: what the notes say now
// reaches it with the next message only when they changed (the rules in the system prompt are read again whenever its agent process starts).
const seen = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const NOTES_CHANGED = 'The project notes changed since you last got them. Their start now (notes_read gives all):';
// Said where the orchestrator writes its reply: measured with a small orchestrator, two independent parts went to one runner twice and the user
// was never told why, though the prompt asks for it. The reminder at the moment of the reply is what a small model follows.
const ONE_RUNNER_WHY = 'Parts that do not need each other\'s result run on runners of their own at the same time (the same files or subject is no reason to keep them together where runners have worktrees). If you gave them all to this one runner, say why in a few words in your reply: which part needs which.';
// Steps added for a runner that works wait behind what it is doing: said where the choice is made.
const BEHIND_STEPS = ' If these steps are separate work that does not need what it is doing now, they should not wait here: start a runner of their own on the same task (runner_start with task_id).';
// runner_start's and runner_send's new_task: the task made in the same call.
const newTask = draft => {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw fault('INVALID_INPUT', '"new_task" is { title, steps }.');
  return { title: draft.title, ...(draft.steps !== undefined && { steps: draft.steps }) };
};
const said = event => (event.blocks ?? []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim();

// What the orchestrator reads when a runner's report put its task on waiting (ledger.js `blocked_on`): what ADE did for that kind of wait, and what is left to it.
const WAIT_NEXT = {
  user_decision: 'The user sees it as a card in 확인 필요 and their answer reaches you as their message: do not ask them again; go on from their answer.',
  user_action: 'The user sees it as a card with a "done" button (and a box for their words) in 확인 필요 and their answer reaches you as their message: do not ask them again; go on then.',
  until_time: 'ADE looks again at that time, ends the wait and tells you: do not queue a reminder.',
  external: 'ADE has you look again on a schedule and asks the user after a few checks without a result: do not queue a reminder.',
  error: 'Deal with it: get it going again (another account, a fix, the user through ask_user), or close the task. The user sees nothing for it meanwhile; if it stands for about half an hour ADE asks them (retry or close) in your name, and their answer reaches you as their message.'
};
// A runner's wait that ADE held back because another runner is still on the task (ledger.js report): the user has no card for it yet. Said in full, so the
// orchestrator does not take it for a card the user already has (seen: it told the user a runner's question card waited for an answer, and there was none).
const heldLine = task => ` It asked for its task "${clip(task.title, 60).replaceAll('"', "'")}" to wait (${task.heldWait.wait.kind}: "${clip(task.heldWait.wait.what, 120).replaceAll('"', "'")}"), but another runner is still on that task, so ADE has not put it on waiting yet and the user has no card for it: ADE does once no runner works on the task. If the user must be asked sooner, put it on waiting yourself (task_upsert blocked_on, from runner_read).`;
const waitLine = task => ` Its task "${clip(task.title, 60).replaceAll('"', "'")}" is now on waiting on the board (${task.blockedOn.kind}: "${clip(task.blockedOn.what, 120).replaceAll('"', "'")}"), not closed. ${WAIT_NEXT[task.blockedOn.kind] ?? ''}`;

// launch: how runner_start and runner_send to a resting runner hand over the first message (feedback #60, docs/plan/ORCH_PARALLEL_INPUT_20261216.md 1단계).
//   'wait'        the tool call returns once the runner has its message (its process started, its worktree made, the start gate passed): the old way
//   'background'  the call returns once the runner and its task are on the ledger; the rest goes on outside the orchestrator's turn, and a failure
//                 reaches the orchestrator as a notice. Measured on real orchestrators: runner_start took 2.7 s at the median and up to 18.3 s of a turn.
//   The local server uses 'background'; `wait: true` on a call (and a start the queue runs) keeps the old way for that call.
export function createRunners({ store, host, now = Date.now, newId = randomUUID, setTimer = setTimeout, clearTimer = clearTimeout, gate = createStartGate({ now }), launch = 'wait' }) {
  // runner id -> the hand-over still going on in the background (launch 'background'). A later call about that runner waits for it first.
  const launching = new Map();
  const handOver = (orchId, runnerId, work) => {
    const job = work().catch(() => {}).finally(() => { if (launching.get(runnerId) === job) launching.delete(runnerId); });
    launching.set(runnerId, job);
    return job;
  };
  // chat -> its runner, for the events every chat emits: only a runner's are looked at.
  const byChat = new Map(), key = (projectId, chatId) => `${projectId}\0${chatId}`;
  const stalled = new Map(); // runner id -> the last event time it was reported stalled at
  const liveLines = createLiveLines({ changed: () => host.changed(), setTimer, clearTimer });
  const idleTold = new Map(); // runner id -> the turn end it was reminded about while idle with steps open
  const heard = new Map(); // runner id -> the time of the last turn end this server handled (a catch-up does not count one twice)
  const waitsOwn = new Map(); // runner id -> the turn end not told yet, because the runner still waited for its own background work (turnEnd, tick)
  // How the context rules apply in a project (docs/plan/ORCH_CONTEXT_PACK_20261208.md): its own switch (notes.js prefs), else the app-wide one (settings.js).
  // 'off' is the behavior from before the mailbox: a message to a working runner is folded into its turn.
  async function modeOf(root) {
    const own = (await Promise.resolve(host.prefs?.(root)).catch(() => null))?.contextMode;
    return own && own !== 'inherit' ? own : host.settings().contextMode ?? 'auto';
  }
  // A notice does not break into a turn of the orchestrator either (unless the mode is off, or the turn waits on an approval): it waits for the turn's end,
  // where onChatEvent flushes it. The user's own messages are the ones that fold in.
  const noticeHeld = async orchId => {
    if (host.settings().contextMode === 'off') return false;
    try { return (await host.orchestratorChat(orchId)).state().status === 'working'; } catch { return false; }
  };
  // What waits to be told to an orchestrator is kept in its ledger too (`notices`), so a restart does not lose it (wake.js restore, recover below). Not where the context rules are off.
  const keepNotices = async (orchId, snapshot) => {
    if (host.settings().contextMode === 'off') return;
    if (!snapshot && !(await store.ledger(orchId)).notices) return;
    await store.mutate(orchId, draft => { if (snapshot) draft.notices = snapshot; else delete draft.notices; });
  };
  const waker = createWaker({ now, setTimer, clearTimer, hold: noticeHeld, persist: keepNotices, deliver: async (orchId, lines, held) => {
    const chat = await host.orchestratorChat(orchId);
    const working = ['working', 'attention'].includes(chat.state().status);
    await chat.send(wakeText(chat.busTag(), lines, held), [], { by: 'ade', ...(working && { steer: true }) });
    if (working) await store.journal(orchId, { kind: 'steer', runner: 'orchestrator', why: 'notice' }).catch(() => {});
  } });
  // What an orchestrator told a runner that was working waits here for the runner to reach a place to read it (mailbox.js).
  const mailbox = createMailbox({ store, now, newId, setTimer, clearTimer, host: { steer: (orchId, runnerId, text) => steerMail(orchId, runnerId, text) } });
  const words = createWords({ store, chat: orchId => host.orchestratorChat(orchId) });

  // The layers a new session starts from, per topic (topics.js). Only where the project's mode is not 'off'.
  const topics = createTopics({ root: store.root, now, newId, host: {
    notes: root => Promise.resolve(host.notesText?.(root)).then(item => item ?? ''),
    tasks: (orchId, topicId) => topicTasks(orchId, topicId),
    search: (orchId, ids, query, limit) => api.search(orchId, { query, limit }, ids).then(found => found.hits),
    history: async orchId => (await host.orchestratorChat(orchId)).storedEvents?.() ?? [],
    runner: async (orchId, chatId, projectId) => (await store.ledger(orchId)).runners.find(item => item.id === chatId && item.projectId === projectId),
    runnersOf: async (orchId, topicId) => (await store.ledger(orchId)).runners.filter(item => item.topicId === topicId).map(item => item.id)
  } });
  // How many lines the topic's "## Done" holds, the ones still waiting for a fold included (what the user's 내용 tab lists).
  const doneOf = async (orchId, topicId) => { const got = await topics.get(orchId, topicId).catch(() => null); return got ? doneCount(got.understanding) + got.closeouts.filter(item => !item.folded && item.outcome).length : 0; };
  // A topic's tasks as its sessions' L3 shows them: title, status, steps done, and who works on each.
  async function topicTasks(orchId, topicId) {
    const ledger = await store.ledger(orchId), out = [];
    for (const task of ledger.tasks.filter(item => item.topicId === topicId || (!item.topicId && ledger.runners.some(runner => runner.taskId === item.id && runner.topicId === topicId)))) {
      out.push({ title: task.title, status: task.status, steps: task.steps.length ? `${task.steps.filter(step => step.state === 'done' || step.state === 'skipped').length}/${task.steps.length}` : '',
        runners: ledger.runners.filter(runner => runner.taskId === task.id && runner.state !== 'archived').map(runner => ({ title: clip(runner.title, 50), state: runner.state })) });
    }
    return out.slice(-8);
  }

  const config = async orchId => { const entry = await store.get(orchId); if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404); return { entry, config: await store.config(orchId), effective: effective(host.settings(), await store.config(orchId)) }; };
  async function find(orchId, token) {
    const wanted = str(token, 'runner', 128), list = (await store.ledger(orchId)).runners;
    const found = list.filter(item => item.id === wanted), near = found.length ? found : wanted.length >= 4 ? list.filter(item => item.id.startsWith(wanted)) : [];
    if (near.length === 1) return near[0];
    throw fault(near.length ? 'AMBIGUOUS' : 'NOT_FOUND', near.length ? `"${wanted}" matches more than one runner. Use the full id from overview.` : `No runner matches "${wanted}". overview lists your runners.`, near.length ? 409 : 404);
  }
  // A runner whose chat the user took back (detach) takes no more work from the orchestrator.
  // A runner whose task is still being handed over (launch 'background') is looked up again once that is done: what comes next follows it, in order.
  const settled = async (orchId, token) => { const runner = await find(orchId, token); if (!launching.has(runner.id)) return runner; await launching.get(runner.id); return find(orchId, token); };
  const active = async (orchId, token) => { const runner = await settled(orchId, token); if (runner.detached) throw fault('DETACHED', 'The user took this chat back from you. Start a new runner for more work.', 409); return runner; };
  // A retired runner takes nothing next: the tasks that named it (task_upsert next_runner) go back to having nobody planned.
  const patch = (orchId, runnerId, change) => store.mutate(orchId, ledger => { const runner = ledger.runners.find(item => item.id === runnerId); if (runner) { Object.assign(runner, typeof change === 'function' ? change(runner) : change); if (runner.state === 'archived') dropNext(ledger, runner.id); } return runner; });
  // A turn failed for want of a login, and the runner is still on the account that failed. One switched to another account since waits for nothing.
  const loginPending = (digest, account) => Boolean(digest.loginRequired) && !(digest.loginAccount && account && digest.loginAccount !== account);
  // The other accounts of a runner's agent the user allowed for runners, as the notice names them (ids and names only).
  const otherAccounts = (agent, current) => (host.accounts?.()?.[agent]?.accounts ?? []).filter(item => item.id !== current && (host.allowedAccount?.(agent, item.id) ?? true)).slice(0, 6).map(item => `${item.id} ("${clip(item.label ?? item.id, 40).replaceAll('"', "'")}")`);
  // runner_set account: the runner's chat moves to another account the way the account chip of a chat does (chat.js set): the next message resumes the
  // same conversation on the new account. That restarts the agent, so it is refused while the runner works (its turn would be cut): wait for the end
  // of the turn, or stop it first. Handed-over (adopted) chats follow the same rule.
  async function switchAccount(orchId, runner, chat, wanted) {
    const was = chat.state().account?.id ?? runner.account;
    if (wanted === was) return { account: wanted, was, note: 'The runner already runs on this account: nothing changed.' };
    if (['working', 'attention'].includes(chat.state().status)) throw fault('CHAT_BUSY', 'This runner is working: moving it to another account restarts its agent and would cut its turn. Wait for its turn to end (you are told), or stop it first (runner_stop), then switch.', 409);
    await host.allow?.(orchId, { agent: runner.agent, account: wanted }); // a spending rule or an API key the user did not allow credit on
    try { await chat.set({ account: wanted }); } catch (error) {
      if (error?.code === 'CHAT_BUSY') throw fault('CHAT_BUSY', 'This runner still has a background task running. Switch its account when that has ended, or stop it first (runner_stop).', 409);
      if (error?.code === 'CHAT_UNSUPPORTED') throw fault('INVALID_INPUT', `A ${runner.agent} runner cannot change its account.`);
      throw error;
    }
    await store.journal(orchId, { kind: 'decision', text: `${runner.title}: moved to the ${runner.agent} account ${wanted}${was ? ` (was ${was})` : ''}`, ...(runner.taskId && { task: runner.taskId }) });
    return { account: wanted, was, note: 'The runner\'s next message goes out on the new account and its conversation continues. Nothing was sent to it: send it its next work (runner_send); a runner that failed on a login needs its task sent again.' };
  }
  // The turn failed on a login that ran out: which account, and that the orchestrator may move the runner to another one the user allowed.
  function loginNotice(runner, chat) {
    const view = chat?.state().account, id = view?.id ?? runner.account, others = otherAccounts(runner.agent, id);
    return `could not run: its ${runner.agent} account${id ? ` ${id}${view?.label ? ` ("${clip(view.label, 40).replaceAll('"', "'")}")` : ''}` : ''} is not signed in (the login expired). This is not an error of the runner: only the user can sign in again. ${others.length ? `Meanwhile you can move it to another account the user allowed for runners (${others.join(', ')}) with runner_set account (nothing of the conversation is lost) and send it its task again with runner_send, or leave it and tell the user in one line that this account needs a sign-in` : 'No other account is allowed for runners: tell the user in one line that this account needs a sign-in'}`;
  }
  // A runner's turn ended (its chat's result event, or one found later that nobody heard: catchUp). Counted once: `lastResultAt` is the end it counted.
  // `held`: the end was counted when it came and only its notice was kept back (waitsOwn): it is told now, not counted again.
  async function turnEnd(mine, projectId, chatId, event, { held = false } = {}) {
    stalled.delete(mine.runnerId);
    const endedAt = Number.isFinite(event.at) ? event.at : now();
    heard.set(mine.runnerId, Math.max(heard.get(mine.runnerId) ?? 0, endedAt));
    const runner = held ? (await store.ledger(mine.orchId)).runners.find(item => item.id === mine.runnerId)
      : await patch(mine.orchId, mine.runnerId, item => ({ turns: (item.turns ?? 0) + 1, costUsd: Number.isFinite(event.costUsd) ? event.costUsd : item.costUsd ?? 0, ...(host.chat(projectId, chatId)?.state().tokens && { tokens: host.chat(projectId, chatId).state().tokens }), lastTurnAt: now(), lastResultAt: endedAt, lastStatus: event.status }));
    if (!runner) return;
    const chat = host.chat(projectId, chatId), events = chat?.storedEvents() ?? [], digest = digestEvents(events), last = digest.lastAnswer;
    // What the first request of its session read from the cache and what it wrote (stats.js): the start the shared prefix is meant to make cheap.
    // With it, the prefix it started from (stats.js prefixOf): the warning counts a miss only against a runner of the same prefix.
    if (!runner.first && await modeOf(runner.root) !== 'off') { const first = firstRequest(events); if (first) { const prefix = prefixOf(events, runnerToolsKey()) ?? {}; await patch(mine.orchId, mine.runnerId, { first: { ...first, ...prefix, at: now() } }); await store.journal(mine.orchId, { kind: 'first_request', runner: runner.id, ...(runner.model && { model: runner.model }), ...(runner.topicId && { topic: runner.topicId }), pack: Boolean(runner.pack), tagIn: chat?.tagIn?.() ?? 'system', ...first, ...prefix }).catch(() => {}); } }
    // What the runner itself reported with task_done is the news; it is told once.
    const report = runner.report && !runner.report.told ? runner.report : null;
    if (report) await patch(mine.orchId, mine.runnerId, item => ({ report: { ...item.report, told: true } }));
    const asked = (await host.waiting?.(mine.orchId))?.byRunner.get(runner.id);
    // A runner that ended with words only, or with a task_done and no report_block, has no result on the board but its summary line: its last words become the
    // task's report (only when the task has none). Not when it asks something or ended on a question: that is not a result.
    if (event.status === 'success' && last?.text?.trim() && !asked && !runner.adopted && runner.taskId && !endsWithQuestion(last.text)) await Promise.resolve(host.lastWords?.(mine.orchId, runner, last.text)).catch(() => {});
    // Pictures it showed only in its chat (an ade-media fence in its last words) are on no card and in no report: they go into its task's report (reports.js chatMedia).
    if (event.status === 'success' && last?.text && !runner.adopted && runner.taskId) await Promise.resolve(host.chatPictures?.(mine.orchId, runner, last.text)).catch(() => {});
    // Turns that are no news wake nobody (seen with real agents: a finished runner's leftover waits ended four turns in a row, each one a turn of
    // the orchestrator): a compact ADE ran by itself while the runner was idle, and a turn of a runner whose done was already told that asks nothing.
    const lastUser = events.findLast(item => item.kind === 'user'), ownCompact = lastUser?.text === '/compact' && lastUser.by === 'ade';
    const asked4compact = compactAsked.delete(runner.id);
    const quiet = !report && !asked && event.status === 'success' && ((ownCompact && !asked4compact) || (runner.report?.told && runner.report.status === 'done'));
    // Done and quiet: the runner's session ends (its conversation stays, runner_send continues it), so it holds no place and leaves nothing running
    // that could end another turn later. It ends for good when nothing comes back to it (lifecycle.js: its task closed, not pinned, nothing planned
    // or queued for it), else it is parked. One that still runs something (a server the report points to) keeps its session; it holds no place either.
    // Amendments held while it worked are its next turn (mailbox.js): a runner that got one is not parked.
    const mailed = event.status === 'success' ? await flushMail(mine.orchId, runner) : 0;
    const park = !mailed && !runner.adopted && runner.report?.status === 'done' && event.status === 'success' && !asked && Boolean(chat) && !chat.busy?.() && !(chat.replay?.().approvals?.length);
    const settled = park ? await settleAs(mine.orchId, runner) : null;
    // A turn that ended while the runner's own background work still runs (subagents, a background shell) is a wait, not a stop: the end of that work
    // starts its next turn by itself. Measured on a real ledger, 132 of 134 "ended its turn, sent no task_done" notices were this: each one a turn of
    // the orchestrator that could only say "still waiting", and 15 times it sent the runner on in the middle of its own wait. Such an end wakes
    // nobody; it is told later only when that work ends without a turn of the runner (tick). Not when ADE just gave it mail: that notice says so.
    const background = chat?.state().liveTasks?.length ?? 0;
    const waiting = !held && !quiet && !report && !asked && !mailed && event.status === 'success' && background > 0 && !chat.state().limit?.stop;
    if (waiting) { waitsOwn.set(runner.id, event); await store.journal(mine.orchId, { kind: 'turn_waiting', runner: runner.id, tasks: background }).catch(() => {}); }
    else waitsOwn.delete(runner.id);
    if (!quiet && !waiting) {
      // A runner that spent its budget was stopped by ADE: the notice says how much went and what to weigh, because the next step is the orchestrator's.
      const spent = runner.budget && chat?.state().limit?.stop ? chat.state() : null;
      // Its login ran out and no other account may take its place: only the user can fix it, so the user is asked now (a card), not after the orchestrator thinks of it.
      const account = chat?.state().account?.id ?? runner.account;
      const loginCard = !report && runner.taskId && loginPending(digest, account) && !otherAccounts(runner.agent, account).length
        ? await host.createTask(mine.orchId, { task: runner.taskId, blocked_on: { kind: 'user_action', what: `${runner.agent} 로그인이 만료됐어요. 로그인한 뒤 '했어요'를 눌러 주세요.` } }, { quiet: true }).then(() => true, () => false) : false;
      const how = report ? `reported ${report.status}: "${clip(report.summary, 400).replaceAll('"', "'")}"` : spent ? `was stopped: its budget of ${money(runner.budget.usd)} (counted from ${new Date(runner.budget.at).toISOString()}) is spent, ${money(spentBy(runner, spent))} in all over ${runner.turns ?? 0} turns` : loginPending(digest, chat?.state().account?.id ?? runner.account) ? `${loginNotice(runner, chat)}${loginCard ? '. ADE already put a card in 확인 필요 for the user and the task is on waiting for it: do not ask the user again; go on when their click reaches you' : ''}` : event.status === 'success' ? 'ended its turn' : `stopped (${event.status}${event.text ? `: ${clip(event.text, 200)}` : ''})`;
      // ADE closes a task once its runners reported it done (ledger.js report); one still open is named so the orchestrator closes it or keeps it current.
      // A runner that answered and never sent task_done (seen with a small model on a short question) leaves its task open: the orchestrator is
      // told, so the board does not keep an answered task "active".
      const silent = !report && !runner.report && event.status === 'success' && Boolean(last);
      const task = (report || silent) && runner.taskId ? (await store.ledger(mine.orchId)).tasks.find(item => item.id === runner.taskId) : null;
      const taskLine = silent ? (task?.status === 'active' ? ` It sent no task_done and its task "${clip(task.title, 60).replaceAll('"', "'")}" is still open: if its last words finish it, close it with task_upsert (status done, a summary); if not, tell it what is left.${unsureLine(task)}${stepsLine(openSteps(task))}` : '')
        : task?.status === 'waiting' && task.blockedOn ? waitLine(task)
        : task?.status === 'active' && task.heldWait?.runner === runner.id ? heldLine(task)
        : task?.status === 'active' ? ` Its task "${clip(task.title, 60).replaceAll('"', "'")}" is still open on the user's board: close it with task_upsert when nothing is left, or keep its steps current.`
        : task?.status === 'done' && report.status === 'done' ? ` ADE closed its task "${clip(task.title, 60).replaceAll('"', "'")}" on the board${settled === 'archived' ? ' and ended the runner (its conversation is kept: runner_send continues it)' : settled ? ' and parked the runner' : ''}: unless more work follows from it, there is nothing to do.${unmarkedLine(task)}${task.topicId ? doneMergeLine(await doneOf(mine.orchId, task.topicId)) : ''}` : '';
      // The task its orchestrator planned for it next (task_upsert next_runner) is named once it is done: the plan does not get lost in a long conversation.
      const planned = report?.status === 'done' ? (await store.ledger(mine.orchId)).tasks.filter(item => item.nextRunner === runner.id && !CLOSED_TASK.includes(item.status)).sort((a, b) => a.createdAt - b.createdAt) : [];
      // Every task planned for it is named, not only one: the rest would be lost the same way.
      const quote = item => `"${clip(item.title, 60).replaceAll('"', "'")}"`;
      // The oldest first, in the words one plan always had; the others after it.
      const nextLine = planned.length ? ` You planned its next task: ${quote(planned[0])} (next_runner); give it with runner_send task_id "${planned[0].id}" unless that changed.${planned.length > 1 ? ` Also planned for it after that: ${planned.slice(1, 5).map(item => `${quote(item)} (task_id "${item.id}")`).join(', ')}${planned.length > 5 ? `, and ${planned.length - 5} more` : ''}.` : ''}` : '';

      waker.note(mine.orchId, runner.id, `runner ${runner.id.slice(0, 8)} "${clip(runner.title, 60)}" (${runner.agent}, ${path.basename(runner.root)}) ${how}.${taskLine}${nextLine}${spent ? BUDGET_HINT : ''}${mailed ? ` ADE then gave it the ${mailed} amendment${mailed === 1 ? '' : 's'} you sent while it worked, as its next turn: do not send them again.` : ''}${event.status === 'success' && last && !report ? ` Its last words: "${clipEnd(last.text, 300).replaceAll('"', "'")}"` : ''}${event.status === 'success' && last && !report && !asked && endsWithQuestion(last.text) ? ` Its last words end with a question: when the user's request and the ledger settle it, answer it with runner_send; ask_user only when only the user can decide.` : ''}${asked ? ` It asked the user "${clip(asked, 160).replaceAll('"', "'")}" and waits for that answer: the user sees the question, so do not answer it for them.` : ''}`);
    }
    if (settled) await rest(mine.orchId, runner, settled, 'done');
    else { host.changed(); if (runner.report?.status === 'done') void Promise.resolve(host.slotFreed?.(mine.orchId)).catch(() => {}); }
  }
  // A runner whose turn ended with steps of its task still open, and nothing asked of the user, is told to the orchestrator once more when it has been idle
  // for the stall time: the notice at the turn's end may have been read and left (a model that only reports does not send).
  async function idleReminder(mine, chat, minutes) {
    const ledger = await store.ledger(mine.orchId).catch(() => null), runner = ledger?.runners.find(item => item.id === mine.runnerId);
    if (!runner || runner.state !== 'live' || runner.adopted || runner.report || !runner.taskId || !runner.lastTurnAt) return;
    if (idleTold.get(runner.id) === runner.lastTurnAt || now() - runner.lastTurnAt < minutes * 60_000 || chat.state().limit?.stop || chat.replay?.().approvals?.length) return;
    if (chat.state().liveTasks?.length) return; // it waits for its own background work, which starts its next turn: not idle
    const task = ledger.tasks.find(item => item.id === runner.taskId), left = openSteps(task);
    if (task?.status !== 'active' || !left.length || (await host.waiting?.(mine.orchId))?.byRunner.get(runner.id)) return;
    idleTold.set(runner.id, runner.lastTurnAt);
    waker.note(mine.orchId, runner.id, `runner ${runner.id.slice(0, 8)} "${clip(runner.title, 60)}" has been idle for ${Math.round((now() - runner.lastTurnAt) / 60_000)} minutes with its task "${clip(task.title, 60).replaceAll('"', "'")}" not done, and nothing asks the user.${stepsLine(left)} If it is done, close the task (task_upsert).`);
  }
  // A turn end nobody heard: it came while no server listened, or before this one followed the chat (a restart). Found in the chat's stored events and
  // handled as if it had just come, once: counted, the runner parked when it reported done, its orchestrator told. Not while the chat works (its turn
  // is not over), not an end this server handles already, not one from before the runner started (a chat handed over brings its old turns).
  async function catchUp(orchId, runner) {
    if (runner.state !== 'live') return false;
    const chat = host.chat(runner.projectId, runner.chatId);
    if (!chat || chat.state().status !== 'idle') return false;
    const end = (chat.storedEvents?.() ?? []).findLast(event => event.kind === 'result'), at = end?.at;
    if (!Number.isFinite(at) || at < (runner.startedAt ?? 0) || at <= (runner.lastResultAt ?? runner.lastTurnAt ?? 0) || at <= (heard.get(runner.id) ?? 0)) return false;
    await store.journal(orchId, { kind: 'turn_caught_up', runner: runner.id, endedAt: at }).catch(() => {});
    await turnEnd({ orchId, runnerId: runner.id }, runner.projectId, runner.chatId, end);
    return true;
  }
  // Every live runner whose chat is open is followed, and no turn end of it goes unheard. At the start of the server and on every tick: a chat the server
  // opened by itself (its agent kept running through a restart) is not left out.
  async function followAll() {
    for (const entry of await store.list()) {
      if (entry.archivedAt) continue;
      for (const runner of (await store.ledger(entry.id)).runners) {
        if (runner.state !== 'live' || !host.chat(runner.projectId, runner.chatId)) continue;
        const own = { ...runner, orchId: entry.id };
        if (!byChat.has(key(runner.projectId, runner.chatId))) await session(own, { open: true }).catch(() => null);
        if (byChat.has(key(runner.projectId, runner.chatId))) await catchUp(entry.id, own).catch(() => false);
      }
    }
  }
  // A runner's budget from now on. A chat that reports no cost takes none (the answer then says nothing about a budget).
  async function grant(orchId, runner, chat, usd) {
    if (typeof chat.setLimit !== 'function') return undefined;
    try { await chat.setLimit({ costMore: usd }); } catch { return undefined; }
    const capUsd = chat.state().limit?.cost;
    if (!capUsd) return undefined;
    await patch(orchId, runner.id, { budget: { capUsd, usd, at: now() } });
    return { usd, capUsd };
  }
  // What a message to a runner does about its budget: a stopped runner takes nothing until it is raised, one that has none gets the first one.
  async function budgetFor(orchId, runner, args) {
    const asked = budgetArg(args.budget_usd);
    if (!costed(runner.agent)) return undefined;
    const chat = await session(runner, { open: true }), limit = chat.state().limit;
    if (limit?.stop && asked === undefined) throw fault('BUDGET_REACHED', `This runner reached its budget (${limit.stop}) and was stopped at ${money(spentBy(runner, chat.state()))} spent. Read what it did (runner_read), then either give it more (budget_usd on this call or on runner_set) or leave it resting; its work so far is kept.`, 409);
    if (asked === undefined && limit?.cost) return undefined;
    return grant(orchId, runner, chat, asked ?? BUDGET.start);
  }
  // What takes one of the places the limit counts: a live runner, except one that reported its work done and is no longer working (it only waits to be
  // parked or given more). Counted that way, finished runners no longer stop new work from starting.
  const working = chat => Boolean(chat && ['working', 'attention'].includes(chat.state().status));
  // A chat the user handed over (adopt) is theirs as much as the orchestrator's: it takes a place only while it works.
  const occupies = runner => runner.state === 'live' && (runner.adopted ? working(host.chat(runner.projectId, runner.chatId)) : !(runner.report?.status === 'done' && !working(host.chat(runner.projectId, runner.chatId))));
  const taken = async orchId => (await store.ledger(orchId)).runners.filter(occupies).length;
  const limitOf = rules => Math.min(rules.runners.maxActive, HARD_LIMIT);
  async function roomFor(orchId, rules) {
    const live = await taken(orchId);
    if (live >= limitOf(rules)) throw fault('RUNNER_LIMIT', `${live} runners are working and the limit is ${rules.runners.maxActive}. Continue one of them (runner_send), close one (runner_close), or queue the work (queue_add).`, 409);
  }
  // Parked: the session ends, the conversation stays. A place may have come free for work that waits for one (queue.js).
  async function rest(orchId, runner, next, by) {
    const project = host.projectById(runner.projectId), chat = host.chat(runner.projectId, runner.chatId);
    byChat.delete(key(runner.projectId, runner.chatId)); stalled.delete(runner.id); liveLines.forget(key(runner.projectId, runner.chatId));
    // A chat the user handed over stays open in their tab: it only stops being a runner.
    if (runner.adopted) await letGo(runner, chat);
    else if (chat && project) await host.closeChat(project, runner.chatId, { forget: false });
    await patch(orchId, runner.id, { state: next, closedAt: now() });
    await host.released?.(orchId, runner.id); // a runner that rests edits nothing
    await store.journal(orchId, { kind: 'runner_close', runner: runner.id, state: next, ...(by && { by }) });
    if (next === 'archived') { await host.retired?.(orchId, runner.id); void tidy(orchId, runner.id); }
    host.changed();
    void Promise.resolve(host.slotFreed?.(orchId)).catch(() => {});
  }
  // Ended or resting (lifecycle.js): a runner that nothing comes back to ends now instead of resting until the keep time.
  const queuedFor = async orchId => { try { return await host.queuedFor?.(orchId) ?? []; } catch { return []; } };
  const settleAs = async (orchId, runner) => keepReason(runner, { tasks: (await store.ledger(orchId)).tasks, queued: await queuedFor(orchId) }) ? 'parked' : 'archived';
  // An ended runner's own worktree goes, unless it holds work that would be lost (lifecycle.js worktreeVerdict): then the board says why it stayed.
  // One at a time: a sweep after an update may find many.
  let tidying = Promise.resolve();
  function tidy(orchId, runnerId) {
    tidying = tidying.then(async () => {
      const runner = (await store.ledger(orchId).catch(() => null))?.runners.find(item => item.id === runnerId);
      if (!runner || runner.state !== 'archived' || runner.adopted || runner.detached || !host.tidy) return;
      let done;
      try { done = await host.tidy(runner); } catch (error) { done = { kept: `지우지 못해 남겨 두었어요: ${clip(error?.message ?? String(error), 120)}` }; }
      if (!done) return;
      await patch(orchId, runnerId, item => {
        const next = { tidiedAt: now(), worktreeKept: undefined };
        if (done.kept) next.worktreeKept = { why: done.kept, ...(done.path && { path: done.path }), ...(done.branch && { branch: done.branch }) };
        if (done.removed) next.worktreeRemoved = { ...(done.branch && { branch: done.branch }), branchDeleted: done.branchDeleted === true, at: now() };
        return { ...next, ...(item.worktreeRemoved && !done.removed && { worktreeRemoved: item.worktreeRemoved }) };
      });
      if (done.removed) await store.journal(orchId, { kind: 'worktree_tidy', runner: runnerId, removed: true, branchDeleted: done.branchDeleted === true }).catch(() => {});
      else if (done.kept && !runner.worktreeKept) await store.journal(orchId, { kind: 'worktree_tidy', runner: runnerId, kept: true }).catch(() => {});
      if (done.removed || (done.kept && runner.worktreeKept?.why !== done.kept)) host.changed();
    }).catch(() => {});
    return tidying;
  }
  const letGo = async (runner, chat = host.chat(runner.projectId, runner.chatId)) => {
    if (!chat || chat.orch() !== runner.orchId) return;
    await chat.setRole(undefined); await chat.setWriteGuard?.(null).catch(() => {});
  };
  const compactAsked = new Set(); // runners whose /compact their orchestrator asked for: its end is news, an idle compact's is not
  // A Claude runner's file tools ask before writing outside what its orchestrator may use (write-guard.js; the chat adds its own folders).
  // Best effort: a runner is never kept from starting because the guard could not be set.
  const guard = async (orchId, chat) => { try { const roots = await host.reach?.(orchId); if (roots) await chat.setWriteGuard?.(roots); } catch { /* the turn's end still tells (claims.js) */ } };
  // A parked runner's session is opened again when it is needed; its conversation resumes where it stopped.
  async function session(runner, { open = false } = {}) {
    const live = host.chat(runner.projectId, runner.chatId);
    // A handed-over chat the orchestrator let go (it rested) is still open in the user's tab: it becomes the runner again.
    if (live && open && runner.adopted && live.role() !== 'runner') {
      if (live.role()) throw fault('FORBIDDEN', 'That chat belongs to another orchestrator now.', 409);
      await live.setRole('runner', runner.orchId, { adopted: true }); await guard(runner.orchId, live);
      byChat.set(key(runner.projectId, runner.chatId), { orchId: runner.orchId, runnerId: runner.id });
    }
    // A chat that is open already is followed too. After a restart the server opens the chats whose agent kept running (index.js adoptChats) before this
    // looks: returning them unregistered left their turn ends unheard (seen: four runners whose turns ended after a restart were never counted, parked or
    // told to their orchestrator, and their tasks stayed open with a step in progress).
    if (live) { if (open && runner.state !== 'archived' && live.role?.() === 'runner' && live.orch?.() === runner.orchId) byChat.set(key(runner.projectId, runner.chatId), { orchId: runner.orchId, runnerId: runner.id }); return live; }
    if (!open) return null;
    const project = await host.project(runner.root);
    const chat = await host.openChat(project, runner.chatId, { cwd: runner.cwd, agent: runner.agent, defaults: {} });
    await chat.setRole('runner', runner.orchId, { adopted: runner.adopted === true });
    await guard(runner.orchId, chat); // the orchestrator's projects may have changed while it rested
    byChat.set(key(project.id, runner.chatId), { orchId: runner.orchId, runnerId: runner.id });
    return chat;
  }
  const eventsOf = async runner => host.chat(runner.projectId, runner.chatId)?.storedEvents() ?? host.events(runner.projectId, runner.chatId).catch(() => []);
  // What ADE writes above the orchestrator's words: who sends, that the user delegated this work to it, and what may be done with finished work.
  // `keys`: the tasks (or the runner, for one on no task) the message is about: the user is quoted only on those (words.js).
  async function letter(orchId, target, text, keys) {
    const { entry, effective: rules } = await config(orchId), from = await host.orchestratorChat(orchId), state = from.state(), to = target.state();
    const quoted = await words.of(orchId, keys);
    // With nothing of theirs about this work, the runner still learns which language they read.
    const language = !quoted.length && from.recentUserInstructions().some(item => /[가-힣]/.test(item.text)) ? 'Korean' : '';
    return host.message({ from: { id: entry.chatId, agent: entry.agent, title: entry.title, sessionId: state.sessionId || '', lastUsers: quoted, ...(language && { language }) },
      to: { busTag: target.busTag(), permissionMode: acp(target.agent) && to.runEverything === true ? 'bypassPermissions' : to.permissionMode }, text, relation: 'runner', finish: await finish(rules.commit, to.worktreeInfo?.path || to.cwd || target.cwd), standing: host.standingRules?.() ?? null });
  }
  // The finish line for a runner in `folder`: no remote means no push; a remote that turns the saved GitHub login away means the runner is told so now.
  async function finish(policy, folder) {
    await (host.refreshUserToken ?? refreshUserToken)();
    const remote = await remoteOf(folder), { policy: done } = finishPolicy(policy);
    const asks = remote && folder && host.git && (done === 'push' || done === 'pr') && await host.git(folder).catch(() => null);
    return finishLine(policy, { remote, login: asks ? await (host.pushLogin ?? sharedPushLogin)(folder) : 'ok', token: !!process.env.GH_TOKEN });
  }
  // A folder that is no Git repository (or cannot be read) is taken as having a remote: its line stays the user's setting.
  const remoteOf = async folder => {
    try { return !folder || !host.git || !await host.git(folder) ? true : await (host.hasRemotes ?? hasRemotes)(folder); } catch { return true; }
  };
  // What a message to a runner does when it works (contextMode, mailbox.js). Off, or a runner that rests: as before. Otherwise the message is held in the
  // runner's mailbox and read at its next step or the start of its next turn; only `stops` goes into the running turn at once.
  async function deliver(orchId, runner, text, { impact, task = runner.taskId } = {}) {
    const chat = await session(runner, { open: true }), working = ['working', 'attention'].includes(chat.state().status);
    if (working && await modeOf(runner.root) !== 'off') return hold(orchId, runner, chat, text, impactOf(impact ?? 'adds'), task);
    if (working && acp(chat.agent)) throw fault('CHAT_BUSY', 'This runner is working and its agent takes no message mid-turn. Wait for its turn to end (you are told), or stop it first.', 409);
    // A runner that rests reads what was held for it first, in the same turn.
    const held = working ? [] : await mailbox.take(orchId, runner.id, 'turn');
    await chat.send(await letter(orchId, chat, held.length ? `${frame(held)}\n\n${text}` : text, keysOf(runner, task, held)), [], { by: 'plugin', ...(working && { steer: true }) });
    if (working) await store.journal(orchId, { kind: 'steer', runner: runner.id, why: 'send' }).catch(() => {});
    return working ? 'steered' : 'sent';
  }
  const keysOf = (runner, task, items = []) => [task, ...items.map(item => item.task), runner.id];
  async function hold(orchId, runner, chat, text, impact, task) {
    const users = await words.of(orchId, keysOf(runner, task));
    if (impact === 'stops') {
      if (acp(chat.agent)) throw fault('CHAT_BUSY', 'This runner is working and its agent takes no message mid-turn. Stop it with runner_stop.', 409);
      const item = await mailbox.put(orchId, runner, { text, impact, users, task });
      await chat.send(await letter(orchId, chat, frame([item]), keysOf(runner, task, [item])), [], { by: 'plugin', steer: true });
      await mailbox.read(orchId, [item.id], 'stop');
      return 'steered';
    }
    await mailbox.put(orchId, runner, { text, impact, users, task });
    return 'queued';
  }
  // The delay of a held amendment is over (mailbox.js late): it goes into the running turn, framed as an amendment. False when the runner does not work.
  async function steerMail(orchId, runnerId, text) {
    const runner = (await store.ledger(orchId)).runners.find(item => item.id === runnerId), chat = runner && host.chat(runner.projectId, runner.chatId);
    if (!chat || acp(chat.agent) || !['working', 'attention'].includes(chat.state().status)) return false;
    await chat.send(await letter(orchId, chat, text, keysOf(runner, runner.taskId, await mailbox.unread(orchId, runnerId))), [], { by: 'plugin', steer: true });
    return true;
  }
  // The user changed their standing rules: a working runner is told at once (a rule taken back must stop allowing now, not at its next message).
  // A resting one reads the current list in the header of whatever reaches it next, and so does an agent that takes no message mid-turn.
  async function rulesChanged() {
    const standing = host.standingRules?.();
    if (!standing) return;
    for (const entry of await store.list()) {
      for (const runner of (await store.ledger(entry.id).catch(() => null))?.runners ?? []) {
        const chat = runner.state === 'live' && host.chat(runner.projectId, runner.chatId);
        if (!chat || chat.orch() !== entry.id || acp(chat.agent) || !['working', 'attention'].includes(chat.state().status)) continue;
        try {
          await chat.send(rulesNotice(chat.busTag(), standing), [], { by: 'ade', steer: true });
          await store.journal(entry.id, { kind: 'steer', runner: runner.id, why: 'rules' });
        } catch { /* its next message carries the list */ }
      }
    }
  }
  // What was held for a runner goes out as its next turn when its turn ended well (or, from tick, when it has waited the delay and the runner rests).
  // Returns how many amendments it carried.
  async function flushMail(orchId, runner, { force = false } = {}) {
    if (await modeOf(runner.root) === 'off') return 0;
    const items = (await mailbox.unread(orchId, runner.id)).filter(item => !force || now() - item.at >= MAIL.delayMs);
    const chat = host.chat(runner.projectId, runner.chatId);
    if (!items.length || !chat || chat.state().status !== 'idle') return 0;
    try { await chat.send(await letter(orchId, chat, frame(items), keysOf(runner, runner.taskId, items)), [], { by: 'plugin' }); } catch { return 0; } // it stays unread: the next send or tick carries it
    await mailbox.read(orchId, items.map(item => item.id), 'turn');
    // The amendment is work after what it reported: that report is no longer its word.
    await patch(orchId, runner.id, { report: undefined, state: 'live' });
    return items.length;
  }

  // An ended runner takes work again: its session opens on its kept conversation. One whose own worktree was removed when it ended gets a new one
  // (from the default branch) so it does not edit the shared project folder; the orchestrator is told where it works now.
  async function revive(orchId, runner) {
    const chat = await session(runner, { open: true }), gone = runner.worktreeRemoved;
    let note = 'It had ended; its conversation continues where it stopped.';
    if (gone && runner.worktree && chat.enterWorktree) {
      const branch = gone.branch ? ` (its old branch ${gone.branch} ${gone.branchDeleted ? 'was merged and deleted' : 'is kept'})` : '';
      try { const info = await chat.enterWorktree(); note += ` Its worktree was removed when it ended${branch}; it now works in a new worktree${info?.branch ? ` on ${info.branch}` : ''} from the default branch.`; }
      catch (error) { note += ` Its worktree was removed when it ended${branch} and a new one could not be made (${clip(error?.message ?? String(error), 160)}): it works in the project folder.`; }
    }
    await patch(orchId, runner.id, { worktreeRemoved: undefined, worktreeKept: undefined, tidiedAt: undefined });
    await store.journal(orchId, { kind: 'runner_revive', runner: runner.id }).catch(() => {});
    return note;
  }

  // The first part of the message that starts an orchestrator's swapped session (thin.js): what ADE's records say, not what a model remembers.
  async function primer(orchId, { tag, runnerChat } = {}) {
    if (runnerChat) return runnerPrimer(orchId, runnerChat);
    const chat = await host.orchestratorChat(orchId), ledger = await store.ledger(orchId), at = now(), since = ledger.thin?.since;
    const [overview, journal] = [await api.overview(orchId), await store.readJournal(orchId, 400)];
    const answer = digestEvents(chat.storedEvents?.() ?? []).lastAnswer?.text ?? '';
    const text = primerText({ tag, at, since, overview, changes: changesSince({ ledger, journal, since, at }), users: chat.recentUserInstructions?.(THIN.users, THIN.userChars) ?? [], answer });
    await store.journal(orchId, { kind: 'orch_primer', chars: text.length, tasks: overview.tasks?.length ?? 0, runners: overview.runners?.length ?? 0, ...(since && { sinceMin: Math.round((at - since) / 60_000) }) }).catch(() => {});
    return text;
  }
  // A runner's session ADE swapped (thinSessions) goes on with the same task from ADE's records: the topic's state now, the task as last given, its steps and its last result.
  // The project base and the understanding stay in its instructions (setPackPrompt), so they are not written again.
  async function runnerPrimer(orchId, chatId) {
    const ledger = await store.ledger(orchId), runner = ledger.runners.find(item => item.chatId === chatId && item.state !== 'archived');
    if (!runner) return '';
    const task = runner.taskId ? ledger.tasks.find(item => item.id === runner.taskId) : null;
    const pack = runner.topicId ? await topics.assemble(orchId, { topicId: runner.topicId, root: runner.root, task }).catch(() => null) : null;
    const steps = task ? await host.stepsText?.(orchId, task.id).catch(() => '') ?? '' : '', last = task?.results?.at(-1);
    const text = ['[ADE started a new session of this chat: the old conversation had grown large or gone quiet. Go on with the same work; what ADE\'s records say about it follows. Read the files again rather than trusting what you remember.]',
      pack?.state, runner.task && `Your task as last given:\n${runner.task}`, steps, last?.summary && `Its last result (${last.status}): ${clip(last.summary, 400)}`].filter(Boolean).join('\n\n');
    await store.journal(orchId, { kind: 'runner_primer', runner: runner.id, chars: text.length }).catch(() => {});
    return text;
  }
  // The first request of the session ADE swapped in (thin.js): what it read from the cache and wrote, once.
  async function swapStart(orchId, chat) {
    const ledger = await store.ledger(orchId);
    if (!ledger.thin || ledger.thin.first) return;
    const events = chat.storedEvents?.() ?? [], at = events.findLastIndex(event => event.kind === 'divider' && event.reason === 'swap');
    const first = at < 0 ? null : firstRequest(events, at);
    if (!first) return;
    await store.mutate(orchId, draft => { if (draft.thin) draft.thin.first = { ...first, at: now() }; });
    await store.journal(orchId, { kind: 'orch_first_request', ...first });
  }
  // What the context work costs and saves (stats.js), read from the journal, the topics' counters and the runners. Kept for a few seconds: the board asks often.
  const efficiencyAt = new Map();
  async function efficiency(orchId, { fresh = false } = {}) {
    const kept = efficiencyAt.get(orchId);
    if (!fresh && kept && now() - kept.at < 10_000) return kept.value;
    const list = await topics.summary(orchId).catch(() => []), withLines = await Promise.all(list.map(async topic => ({ ...topic, lines: await topics.stats(orchId, topic.id).catch(() => []) })));
    const value = efficiencyOf({ journal: await store.readJournal(orchId, 2000), runners: (await store.ledger(orchId)).runners, topics: withLines, now: now(), mode: host.settings().contextMode });
    efficiencyAt.set(orchId, { at: now(), value });
    return value;
  }
  // Only what is wrong reaches the orchestrator's overview (stats.js SIGNALS); the board shows all of it.
  async function efficiencyWarn(orchId) {
    if (host.settings().contextMode === 'off') return {};
    const found = await efficiency(orchId).catch(() => null);
    return found?.signals.length ? { efficiency: { signals: found.signals } } : {};
  }
  // An orchestrator that is quiet and big (or quiet for long) goes on in a new session of the same chat (thin.js). Claude only: the cache that makes the old one dear is Claude's.
  async function thinSessions() {
    if (host.settings().contextMode === 'off') return;
    for (const entry of await store.list()) {
      if (entry.archivedAt) continue;
      await thinRunners(entry.id).catch(() => {});
      if (entry.agent !== 'claude') continue;
      const chat = await host.orchestratorChat(entry.id).catch(() => null);
      if (!chat?.reset || chat.role?.() !== 'orchestrator') continue;
      const ledger = await store.ledger(entry.id), lastEventAt = chat.storedEvents?.().at(-1)?.at ?? 0, asked = (await host.waiting?.(entry.id).catch(() => null))?.own?.length ?? 0;
      // A model changed while the conversation was big waits for the end of the turn: the new session starts now (chat.js settleModel), else the CLI is told the model.
      if (chat.modelSwapDue?.()) { await chat.settleModel(); continue; }
      const due = swapDue({ state: chat.state(), at: now(), lastEventAt, lastSwapAt: ledger.thin?.at ?? 0, asked, base: sessionBase(chat.storedEvents?.() ?? []) });
      if (!due) continue;
      await swapSession(entry.id, chat, due, lastEventAt);
    }
  }
  // A Claude runner that is quiet and big (or quiet for long) goes on the same way, in a new session of the same chat and the same folder: the shared context (its topic's
  // layers, the task's steps and results) is what it starts from. Not a chat the user handed over (they read it), not one whose task waits on the user.
  async function thinRunners(orchId) {
    const ledger = await store.ledger(orchId);
    for (const runner of ledger.runners.filter(item => item.state === 'live' && item.agent === 'claude' && !item.adopted)) {
      const chat = host.chat(runner.projectId, runner.chatId);
      if (!chat?.reset || chat.role?.() !== 'runner') continue;
      const task = runner.taskId ? ledger.tasks.find(item => item.id === runner.taskId) : null;
      const due = swapDue({ state: chat.state(), at: now(), lastEventAt: chat.storedEvents?.().at(-1)?.at ?? 0, lastSwapAt: runner.swaps?.at ?? 0, asked: task?.status === 'waiting' ? 1 : 0, base: sessionBase(chat.storedEvents?.() ?? []) });
      if (!due) continue;
      try { await chat.reset({ swap: true }); } catch { continue; }
      // The new session starts from the topic's layers as they are fixed now (the ones its primer's state is told against, and new sessions of the topic share).
      if (runner.topicId && typeof chat.setPackPrompt === 'function') { const pack = await topics.assemble(orchId, { topicId: runner.topicId, root: runner.root, task }).catch(() => null); if (pack) await chat.setPackPrompt(pack.system).catch(() => {}); }
      await patch(orchId, runner.id, { swaps: { count: (runner.swaps?.count ?? 0) + 1, at: now(), tokens: due.tokens, log: [...(runner.swaps?.log ?? []), { at: now(), why: due.why, ...(due.tokens && { tokens: due.tokens }) }].slice(-SWAPS_KEPT) } });
      await store.journal(orchId, { kind: 'runner_swap', runner: runner.id, ...due }).catch(() => {});
      host.changed();
    }
  }
  async function swapSession(orchId, chat, due, lastEventAt) {
    try { await chat.reset({ swap: true }); } catch { return false; } // busy, a background task: the next look
    await store.mutate(orchId, draft => { draft.thin = { at: now(), since: lastEventAt }; });
    await store.journal(orchId, { kind: 'orch_swap', ...due }).catch(() => {});
    host.changed();
    return true;
  }
  // The user changed the orchestrator's model (chat.js set): going on in the same session would write the whole conversation again for the new model, so a quiet one of some size
  // goes on in a new session instead, from ADE's records. False: it stays, and the chat tells the CLI the new model.
  async function swapForModel(orchId, chat) {
    if (host.settings().contextMode === 'off' || chat.role?.() !== 'orchestrator') return false;
    const tokens = chat.state().contextTokens;
    if (!Number.isFinite(tokens) || tokens < THIN.floorTokens) return false;
    const lastEventAt = chat.storedEvents?.().at(-1)?.at ?? 0;
    return swapSession(orchId, chat, { why: 'model', tokens }, lastEventAt);
  }

  async function describe(runner, gitOf, asked) {
    const chat = host.chat(runner.projectId, runner.chatId), events = await eventsOf(runner), digest = digestEvents(events), state = chat?.state();
    const folder = state?.worktreeInfo?.path || state?.cwd || runner.cwd, own = Boolean(state?.worktreeInfo?.path);
    const repo = chatGit(await gitOf(folder), digest, own), judged = repo && !repo.own ? { ...repo, unpushed: 0 } : repo;
    const status = chat ? state.status : 'closed', approvals = chat ? chat.replay().approvals?.length ?? 0 : 0, claims = await host.claimCount?.(runner.orchId, runner.id) ?? 0;
    const account = state?.account?.id ?? runner.account;
    const flags = chat ? judge({ status, digest, git: judged, approvals }, { now: now(), stallMinutes: host.settings().stallMinutes }) : [];
    if (digest.loginRequired && status !== 'working') {
      // A failure of an account the runner was switched away from is no longer an error of the runner, and no login waits.
      const error = flags.indexOf('error');
      if (error >= 0) flags.splice(error, 1);
      if (loginPending(digest, account)) flags.push('login_required');
    }
    return { id: runner.id, title: runner.title, state: runner.state, status, ...(account && { account }), ...(state?.account?.label && { accountLabel: state.account.label }), project: path.basename(runner.root), folder, agent: runner.agent, model: state?.model ?? runner.model ?? null, effort: state?.effort ?? runner.effort ?? null,
      flags, turns: runner.turns ?? 0, costUsd: costed(runner.agent) ? spentBy(runner, state) : null, ...(costed(runner.agent) && runner.budget && { budget: { capUsd: runner.budget.capUsd, ...(Number.isFinite(state?.limit?.now?.cost) && { leftUsd: Math.max(0, Math.round((runner.budget.capUsd - state.limit.now.cost) * 100) / 100) }), ...(state?.limit?.stop && { reached: true }) } }),
      ...(!costed(runner.agent) && { cost: usedTokens(runner.tokens) ? 'not reported by this agent; tokens shows what it used' : 'not reported by this agent', ...(usedTokens(runner.tokens) && { tokens: runner.tokens }) }),
      startedAt: runner.startedAt, lastEventAt: digest.lastEventAt || runner.startedAt, ...(state?.contextTokens !== undefined && { contextTokens: state.contextTokens }),
      ...(digest.lastAnswer && { lastAnswer: clipEnd(digest.lastAnswer.text, 400) }), ...(repo && { git: repo }), ...(digest.limitStop && { limit: digest.limitStop }), ...(digest.error && { error: digest.error }), ...(asked && { asked }), ...(runner.taskId && { task: runner.taskId }), ...(runner.report && { report: { status: runner.report.status, summary: runner.report.summary } }),
      ...(own && { worktree: true }), ...(runner.keep && { pinned: true }), ...(claims && { claims }), ...compactView(runner), ...await adviceView(runner, state) };
  }
  // continue or fresh (advice.js): on a runner's line in overview. Not where the context rules are off.
  async function adviceView(runner, state) {
    if (runner.state === 'archived' || await modeOf(runner.root) === 'off') return {};
    const found = adviceOf(state, now(), { agent: runner.agent, parked: runner.state === 'parked' });
    return found ? { advice: found.advice, adviceWhy: found.why, ...(found.warm !== undefined && { warm: found.warm }) } : {};
  }
  // What happened on the runner's topic since it read it (a closeout of another session, a new understanding): told once to a runner that is continued.
  async function changesNote(orchId, runner) {
    if (!runner.topicId || !runner.pack) return '';
    const change = await topics.changesSince(orchId, runner.topicId, { version: runner.pack.l2, at: runner.pack.at }).catch(() => null);
    if (!change?.changed) return '';
    // What the runner is not told: its own closeouts, and a fold of closeouts it was told about already.
    const lines = change.closeouts.filter(item => item.runner !== runner.id).map(lineOf);
    await store.mutate(orchId, draft => { const item = draft.runners.find(found => found.id === runner.id); if (item) item.pack = { ...item.pack, l2: change.version, at: now() }; });
    if (!lines.length && !change.edited) return '';
    return `[What changed on your topic since you started or last read it${change.version !== runner.pack.l2 ? ` (understanding v${runner.pack.l2} to v${change.version})` : ''}${lines.length ? `, sessions that ended meanwhile:\n${clip(lines.join('\n'), 1500)}` : ''}${change.edited ? `\nThe understanding was rewritten by ${change.by}; it reads now:\n${change.understanding}` : ''}]`;
  }
  // Another session works in this runner's folder without a worktree of its own: starting a second one there would mix their edits, so in 'pack' mode
  // the second waits (the queue starts it when the first one ends) unless it gets a worktree of its own.
  async function folderBusy(orchId, root) {
    const ledger = await store.ledger(orchId);
    return ledger.runners.find(item => item.state === 'live' && item.root === root && !item.worktree && !item.detached && working(host.chat(item.projectId, item.chatId))) ?? null;
  }

  // A new runner on a topic where another one rests: the choice against continuing it, with what the rule said about that one.
  async function choiceFresh(orchId, topicId, newId) {
    const ledger = await store.ledger(orchId);
    for (const other of ledger.runners.filter(item => item.topicId === topicId && item.id !== newId && item.state === 'live')) {
      const chat = host.chat(other.projectId, other.chatId), found = chat && !working(chat) ? adviceOf(chat.state(), now(), { agent: other.agent }) : null;
      if (found) await store.journal(orchId, { kind: 'choice', chose: 'fresh', advice: found.advice, runner: other.id, ...(found.contextTokens !== undefined && { contextTokens: found.contextTokens }), ...(found.warm !== undefined && { warm: found.warm }) }).catch(() => {});
    }
  }
  // The topic of a new runner. 'off': none. Named (id or title; a title that matches nothing makes a new topic), else the task's own, made from the task
  // when it has none yet. A runner on no task and no topic has none: it starts as before.
  async function topicFor(orchId, args, taskId, root) {
    if (await modeOf(root) === 'off') return null;
    const ledger = await store.ledger(orchId), task = taskId && ledger.tasks.find(item => item.id === taskId);
    let topic;
    if (args.topic !== undefined) {
      if (typeof args.topic !== 'string' || !args.topic.trim() || args.topic.length > 200) throw fault('INVALID_INPUT', '"topic" is the id or the name of a topic (overview lists them), or a new name.');
      topic = await topics.resolve(orchId, { topic: args.topic, title: args.topic });
    } else if (task) topic = await topics.resolve(orchId, { topic: task.topicId, title: task.title });
    else return null;
    if (task && task.topicId !== topic.id) await store.mutate(orchId, draft => { const item = draft.tasks.find(found => found.id === task.id); if (item) item.topicId = topic.id; });
    return topic;
  }
  // The layers a new runner is handed, and the user's words that belong to the topic (read from the orchestrator's own record, not from what it wrote). Words
  // kept since the topic's layers were fixed are told in its state (L3), so its instructions stay the ones the topic's other sessions cached (topics.js pinOf).
  async function packFor(orchId, runner, topic, task, taskId) {
    const users = (await words.of(orchId, [taskId, runner.id])).slice(0, 3).map(item => item.text);
    if (users.length) await topics.request(orchId, topic.id, users.reverse());
    const pack = await topics.assemble(orchId, { topicId: topic.id, root: runner.root, task });
    await store.mutate(orchId, draft => { const item = draft.runners.find(found => found.id === runner.id); if (item) item.pack = { l2: pack.versions.l2, at: now(), sizes: pack.sizes }; });
    return pack;
  }

  // The topics an orchestrator has (overview): the name to give runner_start "topic", and how much each holds.
  async function topicsView(orchId) {
    const list = await topics.summary(orchId).catch(() => []);
    return list.length ? { topics: list } : {};
  }

  let sweepTimer = null; // api.soon
  // What the agent bus quotes when the orchestrator writes to one of its runners itself (index.js chat/peers).
  async function quotesFor(orchId, chatId) {
    const runner = (await store.ledger(orchId)).runners.find(item => item.id === chatId);
    return runner ? words.of(orchId, [runner.taskId, runner.id], { live: true }) : [];
  }
  const api = {
    rulesChanged, words, quotesFor,
    topics, primer, thinSessions, swapForModel, efficiency,
    // task_done's closeout (topics.js): kept for the topic of the runner's task (a task moved to another topic takes its closeouts there; the runner's own
    // topic otherwise), folded into what is understood, its details put where topic_detail finds them. `outcome`: the line a finished result adds to "## Done".
    async closeout(caller, input, { summary = '', status = 'done', outcome = '' } = {}) {
      const ledger = await store.ledger(caller.orch), mine = ledger.runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId);
      const task = mine?.taskId ? ledger.tasks.find(item => item.id === mine.taskId) : null, runner = mine && { ...mine, topicId: task?.topicId ?? mine.topicId };
      if (!runner?.topicId) return null;
      const chat = host.chat(runner.projectId, runner.chatId), files = [...digestEvents(chat?.storedEvents?.() ?? []).touched].sort();
      const touched = files.length ? `${files.slice(0, 6).join(', ')}${files.length > 6 ? ` +${files.length - 6}` : ''}` : '';
      const done = await topics.closeout(caller.orch, runner, input, { auto: { touched }, summary, outcome: status === 'done' ? outcome : '' });
      await store.journal(caller.orch, { kind: 'closeout', runner: runner.id, topic: runner.topicId, auto: Boolean(done.record.auto), none: Boolean(done.record.none), folded: Boolean(done.folded), detail: Boolean(done.record.details || input?.details), since: runner.startedAt, files: files.slice(0, 200) }).catch(() => {});
      return { topic: runner.topicId, id: done.id, ...(done.folded && { folded: done.folded.version }) };
    },
    async overview(orchId) {
      const { entry, config: own, effective: rules } = await config(orchId), ledger = await store.ledger(orchId), folders = new Map();
      const gitOf = folder => { if (!folders.has(folder)) folders.set(folder, host.git(folder).catch(() => null)); return folders.get(folder); };
      const waiting = await host.waiting?.(orchId) ?? { own: [], byRunner: new Map() }, mail = await mailbox.counts(orchId);
      const runners = await Promise.all(ledger.runners.filter(item => item.state !== 'archived').map(async item => ({ ...await describe(item, gitOf, waiting.byRunner.get(item.id)), ...(mail.get(item.id) && { mail: mail.get(item.id) }), ...(launching.has(item.id) && { starting: true }) })));
      return { orchestrator: { id: entry.id, title: entry.title, access: own.access, projects: own.projects, ...(own.access === 'auto' && { devFolders: host.settings().devFolders }) },
        ...(knowledgeView(rules.knowledge) && { knowledge: knowledgeView(rules.knowledge) }), limits: { maxActive: rules.runners.maxActive, live: ledger.runners.filter(occupies).length, finish: finishLine(rules.commit), runnerDefault: rules.runnerModel, budgetStart: BUDGET.start }, runners, ...(await topicsView(orchId)), archived: ledger.runners.filter(item => item.state === 'archived').length, ...await efficiencyWarn(orchId), ...(waiting.own.length && { asked: waiting.own }), ...await host.ledgerView?.(orchId) };
    },
    // `queued`: the queue runs a start that waited for a place (queue.js); it fails instead of waiting again.
    async start(orchId, args, { queued = false, said: kept } = {}) {
      // The user's words of the turn that starts this work; a job from the queue brings those of the turn that queued it.
      const said = queued ? kept ?? [] : await words.now(orchId);
      const { effective: rules, config: own } = await config(orchId);
      const task = str(args.task, 'task', 20_000), agent = args.agent === undefined ? 'claude' : args.agent;
      if (!AGENTS.includes(agent)) throw fault('INVALID_INPUT', `"agent" must be one of ${AGENTS.join(', ')}.`);
      const reason = reasonFor(agent, args, rules.runnerModel?.[agent]), picked = runnerPick(agent, args, rules), budgetUsd = budgetArg(args.budget_usd) ?? BUDGET.start;
      if (picked.error) throw fault('INVALID_INPUT', picked.error);
      if (args.task_id !== undefined && args.new_task !== undefined) throw fault('INVALID_INPUT', 'Give either "task_id" (a task that exists) or "new_task", not both.');
      if (args.base !== undefined && (typeof args.base !== 'string' || !args.base.trim())) throw fault('INVALID_INPUT', '"base" is a branch name, or "current" for the commit the project folder is on.');
      // Its auto compact window: what the orchestrator asks for, else the setting (a safety net: the orchestrator decides at task boundaries).
      // 0 is off. Grok Build has none to set, and codex cannot turn it off.
      const window = compactArg(args.compact_window, agent), compactWindow = acp(agent) || (agent === 'codex' && (window ?? rules.compact.window) === 0) ? undefined : window ?? rules.compact.window;
      // "scratch": work that belongs to no project (mail, a wiki, research) runs in a folder of the orchestrator's own, so the orchestrator never does it itself.
      const scratch = args.project === SCRATCH, root = scratch ? await host.scratch(orchId) : await projectFolder(args.project, { settings: host.settings(), config: own });
      if (scratch && (args.worktree || args.add_dirs?.length)) throw fault('INVALID_INPUT', 'A scratch runner has no repository: start it without "worktree" and "add_dirs".');
      if (args.worktree !== undefined && typeof args.worktree !== 'boolean') throw fault('INVALID_INPUT', '"worktree" must be true or false.');
      if (args.add_dirs !== undefined && (!Array.isArray(args.add_dirs) || args.add_dirs.length > ADD_DIRS)) throw fault('INVALID_INPUT', `"add_dirs" must list up to ${ADD_DIRS} folders.`);
      if (args.add_dirs?.length && acp(agent)) throw fault('INVALID_INPUT', `A ${agent} runner takes no extra folders. Start it in the folder it needs, or use claude or codex.`);
      // The user's knowledge store is theirs to name: a runner of an agent that takes extra folders can read it where it works.
      const addDirs = [...new Set([...await Promise.all((args.add_dirs ?? []).map(item => extraFolder(item, { settings: host.settings(), config: own }))), ...(!acp(agent) && rules.knowledge?.folder ? [rules.knowledge.folder] : [])])].filter(item => item !== root);
      // Its own git worktree: the user's rule for the project wins; without one it is the orchestrator's call (default: the shared folder).
      const rule = (await host.prefs?.(root))?.worktree ?? 'auto', folderGit = await host.git(root).catch(() => null), repo = Boolean(folderGit);
      if (rule === 'auto' && args.worktree === true && !repo) throw fault('INVALID_INPUT', 'That folder is not a Git repository, so a runner there cannot have its own worktree. Start it without "worktree".');
      // Left to ADE: a folder with uncommitted changes holds someone's work in progress (the user's, or another chat's), so the runner gets a worktree
      // of its own. Seen: a runner in such a folder made a worktree of its own accord, and the board never learned what it committed.
      const busyFolder = rule === 'auto' && args.worktree === undefined && repo && !scratch && (folderGit.dirty ?? 0) > 0;
      const worktree = repo && (rule === 'always' || (rule === 'auto' && (args.worktree === true || busyFolder)));
      let taskId = args.task_id === undefined ? undefined : await host.findTask(orchId, args.task_id);
      // Every place taken: the start waits in the queue and runs by itself when a place comes free (queue.js waitForSlot), instead of failing and
      // costing the orchestrator a close and a retry. A start the queue itself runs fails instead, and the queue keeps it waiting.
      const busy = !scratch && !worktree && await modeOf(root) === 'pack' ? await folderBusy(orchId, root) : null, places = await taken(orchId) >= limitOf(rules), full = places || Boolean(busy);
      if (busy && !places && (queued || !host.enqueue)) throw fault('RUNNER_LIMIT', `"${busy.title}" works in this folder without a worktree of its own: a second session here would mix their edits. It starts when that one ends (or give it its own worktree: worktree true).`, 409);
      if (full && (queued || !host.enqueue)) await roomFor(orchId, rules);
      const { account, auth } = await host.account(agent, args.account);
      // Nothing is started where a spending rule holds, or on an API key the user did not allow credit on (limits.js). A start that waits is checked when it runs.
      if (!full) await host.allow?.(orchId, { agent, account });
      // The task and its runner in one call: the task is made once everything else has been checked (it stays when the start fails, for task_id).
      if (args.new_task !== undefined) taskId = (await host.createTask(orchId, { ...newTask(args.new_task), status: full ? 'waiting' : 'active' }, { queued: true })).task;
      // More of the same work on a task that exists: its new steps go below the old ones (a start that waits in the queue does not add them twice).
      if (args.steps !== undefined) { if (args.task_id === undefined) throw fault('INVALID_INPUT', '"steps" adds to the task named by "task_id"; a new task takes its steps in "new_task".'); await host.addSteps(orchId, taskId, args.steps); }
      const named = args.title ?? (args.new_task && typeof args.new_task.title === 'string' ? args.new_task.title : undefined);
      if (full) {
        const { new_task: _made, steps: _added, ...rest } = args, later = { ...rest, ...(taskId && { task_id: taskId }), ...(named !== undefined && { title: String(named) }) };
        if (taskId) await words.bind(orchId, [taskId], said);
        const job = await host.enqueue(orchId, { tool: 'runner_start', args: later, note: clip(named ?? task, 120), said });
        host.changed();
        const knows = (await store.ledger(orchId)).runners.filter(item => item.state !== 'archived' && !item.detached && item.root === root).map(item => ({ runner: item.id.slice(0, 8), title: item.title, state: item.state }));
        return { queued: true, job: job.job, position: job.position, ...(taskId && { task: taskId }), ...(job.similar && { similarJobs: job.similar }), ...(knows.length && { runnersInProject: knows }),
          note: `${busy && !places ? `"${busy.title}" works in this folder without a worktree of its own, and in contextMode pack two sessions do not share a folder at once.` : `Every runner place (${rules.runners.maxActive}) is taken by a working runner.`} ADE starts this one by itself as soon as a place is free, and tells you only if it cannot: do not start it again, queue it or poll. If it touches the same code or topic as a waiting job (similarJobs) or a runner in the project (runnersInProject), fold it in instead: queue_merge for a waiting job, or runner_send (task_id) to that runner and then queue_cancel this job, with every requirement carried over.` };
      }
      const project = await host.project(root), id = newId(), title = named === undefined ? clip(task, 60) : str(clip(named, 80), 'title', 80);
      // Its topic (topics.js): named by the orchestrator, else the task's own. Where the project's mode is 'off' nothing of this exists (old start).
      const topic = await topicFor(orchId, args, taskId, root);
      // Auto: safe steps run, risky ones ask the user. An agent without that mode keeps its own default (it asks).
      const chat = await host.openChat(project, id, { cwd: root, agent, defaults: { ...(!acp(agent) && { permissionMode: 'auto' }), ...picked, auth, account } });
      await chat.setRole('runner', orchId);
      const startHead = repo ? await Promise.resolve(host.headOf?.(root)).catch(() => null) : null;
      const runner = { id, orchId, chatId: id, projectId: project.id, root, cwd: root, agent, ...picked, account, title, task: clip(task, 400), state: 'live', startedAt: now(), turns: 0, costUsd: 0, ...(topic && { topicId: topic.id }), ...(startHead && { startHead }), ...(worktree && { worktree: true }), ...(addDirs.length && { addDirs }), ...(compactWindow !== undefined && { compactWindow }), ...(agent === 'claude' && { idleCompact: rules.compact.idle }) };
      await store.mutate(orchId, draft => { draft.runners.push(runner); });
      let budget, lookup;
      await words.bind(orchId, [taskId ?? id], said);
      if (taskId) await host.linkTask(orchId, taskId, id);
      byChat.set(key(project.id, id), { orchId, runnerId: id });
      // A runner that never got its task is not left behind.
      const dropRunner = async () => {
        byChat.delete(key(project.id, id)); await host.closeChat(project, id, { forget: true }).catch(() => {});
        await store.mutate(orchId, draft => { draft.runners = draft.runners.filter(item => item.id !== id); });
      };
      try {
        try { await chat.rename(title); } catch { /* a label only */ }
        // Both are settings of a chat that has not started: the worktree is made with the first message.
        // A runner's worktree starts from the repository's default branch unless its orchestrator named one ("current": the folder's own commit).
        if (worktree) { const base = args.base === undefined ? 'default' : args.base.trim(); if (base !== 'current') await chat.setWorktreeBase?.(base); await chat.set({ worktree: true }); }
        if (addDirs.length) await chat.set({ addDirs });
        // Read by the agent when it starts, so before the first message. An idle Claude runner is compacted before its cache goes cold when the setting says so.
        if (compactWindow !== undefined) await chat.setCompactWindow(compactWindow);
        if (agent === 'claude') await chat.setIdleCompact(rules.compact.idle);
        if (args.artifact === true && agent === 'claude') await chat.setArtifact?.();
        await guard(orchId, chat);
        if (costed(agent)) budget = await grant(orchId, runner, chat, budgetUsd);
        // ADE searches the knowledge store for the task itself (knowledge.js knowledgeLookup); without an answer the runner is told to search.
        // Waited for here even in the background launch: the orchestrator plans from the answer this call returns (knowledgeView).
        lookup = await knowledgeLookup(rules.knowledge, lookupQuery(named, task), { root }).catch(() => null);
      }
      catch (error) { await dropRunner(); throw error; }
      // The first message: the topic's layers, the start gate, and the send that starts the agent (and makes its worktree).
      // In the background (launch) this runs after the call has returned, so none of it holds the orchestrator's turn.
      const firstMessage = async () => {
        const know = lookupLine(rules.knowledge, lookup), steps = taskId ? await host.stepsText?.(orchId, taskId).catch(() => '') ?? '' : '';
        // With a topic the session starts from its layers (the project's notes in full, what is understood, the state now); without, from the start of the notes.
        // What the notes said when it started is kept either way (`notesSeen`): a later message of the orchestrator tells it only when they changed.
        const pack = topic ? await packFor(orchId, runner, topic, task, taskId) : null, excerpt = await host.excerpt?.(root).catch(() => '') ?? '', notes = pack ? '' : excerpt;
        // A Claude runner takes the project base and the topic's understanding as the last part of its instructions (the same text for every session of the topic, so a prompt
        // cache shares it), and only the state with its task; another agent gets all of it in its first message.
        const inInstructions = Boolean(pack) && agent === 'claude' && typeof chat.setPackPrompt === 'function';
        if (inInstructions) await chat.setPackPrompt(pack.system);
        if (pack) await store.journal(orchId, { kind: 'session_start', runner: runner.id, topic: topic.id, topicTitle: topic.title, where: inInstructions ? 'instructions' : 'message', pack: pack.sizes, hints: pack.hints, waiting: pack.waiting, l2: pack.versions.l2, tagIn: chat.tagIn?.() ?? 'system' }).catch(() => {});
        // Sessions that share these instructions start one after the other until the first has put out something: the cache is written once (start-gate.js).
        const gated = inInstructions ? await gate.enter(gateKeyOf(agent, picked.model, account, pack.system), key(project.id, id)) : null;
        if (gated && gated.role !== 'lead') await store.journal(orchId, { kind: 'start_gate', runner: runner.id, topic: topic.id, role: gated.role, waitedMs: gated.waitedMs, avoided: gated.role === 'followed' }).catch(() => {});
        await deliver(orchId, runner, [inInstructions ? pack.state : pack?.text, task, steps, know, notes].filter(Boolean).join('\n\n'), { task: taskId }).catch(error => { gate.abandon(key(project.id, id)); throw error; });
        await patch(orchId, id, { notesSeen: seen(excerpt) });
        // A project of the dev folders is listed from the first runner on (automatic access), so the user sees where this orchestrator works.
        if (own.access === 'auto' && !scratch) await host.grant?.(orchId, root).catch(() => {});
      };
      const background = launch === 'background' && !queued && args.wait !== true, begun = now();
      if (!background) {
        try { await firstMessage(); }
        catch (error) { await dropRunner(); throw error; }
      }
      else handOver(orchId, id, async () => {
        try { await firstMessage(); await store.journal(orchId, { kind: 'launch', runner: id, tool: 'runner_start', ms: now() - begun }).catch(() => {}); }
        catch (error) {
          await dropRunner().catch(() => {});
          const why = clip(error?.message ?? String(error), 300);
          await store.journal(orchId, { kind: 'launch_failed', runner: id, tool: 'runner_start', ms: now() - begun, why }).catch(() => {});
          host.changed();
          waker.note(orchId, id, `runner ${id.slice(0, 8)} "${clip(title, 60)}" could not start after runner_start returned: ${why}. It is gone from the board and holds no place${taskId ? `; its task stays (task_id "${taskId}")` : ''}. Start it again when the cause is fixed (runner_start${taskId ? ` with task_id "${taskId}"` : ''}), or tell the user in one line when only they can fix it.`);
          throw error;
        }
      });
      await store.journal(orchId, { kind: 'runner_start', runner: id, project: root, agent, ...picked, account, ...(reason && { reason }), ...(topic && { topic: topic.id }) });
      if (topic) await choiceFresh(orchId, topic.id, id);
      if (reason) await store.journal(orchId, { kind: 'decision', text: `${title}: ${picked.model ?? ''} ${picked.effort ?? ''}`.replace(/\s+/g, ' ').trim() + ` (${reason})`, ...(taskId && { task: taskId }) });
      host.changed();
      const where = chat.state().worktreeInfo?.path;
      return { runner: id, ...(taskId && { task: taskId }), project: root, agent, ...(budget && { budget }), ...(lookup && { knowledge: lookupStatus(lookup) }), model: chat.state().model ?? picked.model ?? null, effort: chat.state().effort ?? picked.effort ?? null, permissionMode: chat.state().permissionMode,
        ...(topic && { topic: { id: topic.id, title: topic.title, ...(topic.created && { created: true, definition: NEW_TOPIC }) } }), ...(args.topic !== undefined && !topic && { topicNote: 'The context rules are off for this project (contextMode), so the topic was not used.' }),
        worktree: worktree ? where || true : false, ...(addDirs.length && { add_dirs: addDirs }), compact_window: compactWindow === undefined ? 'not adjustable for this agent' : compactWindow === 0 ? 'off' : compactWindow,
        ...(rule !== 'auto' && args.worktree !== undefined && args.worktree !== worktree && { worktreeRule: `The user fixed this project to "${rule}": that wins over what you asked for.` }),
        ...(rule === 'always' && !repo && { worktreeRule: 'The user fixed this project to "always", but it is not a Git repository: the runner works in the folder itself.' }),
        ...(busyFolder && { worktreeRule: `The project folder has ${folderGit.dirty} uncommitted file${folderGit.dirty === 1 ? '' : 's'} (someone's work in progress), so the runner got its own worktree from the default branch. Start it with worktree false only when it must see that work.` }),
        ...(background && { starting: true }),
        note: `${background ? `ADE is handing the task over now (its process${worktree ? ' and its worktree' : ''}): you are told if that fails, and a later call about this runner waits for it` : 'The task was sent'}${worktree ? ' and the runner works in its own git worktree' : '; the runner works in the project folder itself, shared with whoever else works there, so it claims what it edits'}. You are told when its turn ends; do not wait or poll. ${ONE_RUNNER_WHY}` };
    },
    async send(orchId, args, options = {}) {
      const runner = await active(orchId, args.runner), text = str(args.message, 'message', 20_000);
      // New work for a runner that rests is a choice against a new session (advice.js): kept for the statistics, and in 'pack' mode held until the
      // orchestrator says why it goes on with this one although a new one is cheaper.
      const chat = host.chat(runner.projectId, runner.chatId), newWork = args.new_task !== undefined || args.task_id !== undefined, resting = !working(chat);
      const said = options.queued ? options.said ?? [] : await words.now(orchId);
      let note = '';
      if (args.task_id !== undefined && args.new_task !== undefined) throw fault('INVALID_INPUT', 'Give either "task_id" (a task that exists) or "new_task", not both.');
      // A new task for a runner that works waits behind what it is doing (measured over three days: half of the work lined up that way needed nothing
      // from the work before it, and waited 10 to 29 minutes with places free). The orchestrator says what it waits for, or starts it apart.
      // A job from the queue was decided when it was queued.
      const waitReason = typeof args.wait_reason === 'string' ? args.wait_reason.trim() : '';
      if (!resting && args.new_task !== undefined && !options.queued) {
        if (!waitReason) {
          const limit = limitOf((await config(orchId)).effective), free = Math.max(0, limit - await taken(orchId));
          throw fault('RUNS_APART', `This runner works, so a new task would wait behind what it is doing. Work that does not need that result starts now on a runner of its own: runner_start${runner.topicId ? ' with its topic' : ''} (${free} of ${limit} places free; the same files or subject is no reason to wait where runners have worktrees: tell the new runner what this one is changing). Send it here again with "wait_reason" only when it needs what this runner is finishing, when it is a few minutes' work on the same thing, or when the project folder is shared without worktrees. What only adds to its present work goes to runner_amend.`, 409);
        }
        await store.journal(orchId, { kind: 'behind', runner: runner.id, reason: clip(waitReason, 200) }).catch(() => {});
      }
      if (newWork && resting && await modeOf(runner.root) !== 'off') {
        const found = adviceOf(chat?.state(), now(), { agent: runner.agent, parked: runner.state === 'parked' });
        if (found) {
          if (found.advice === 'fresh' && await modeOf(runner.root) === 'pack' && !(typeof args.continue_reason === 'string' && args.continue_reason.trim())) throw fault('FRESH_BETTER', `Starting a new runner is cheaper than continuing this one: ${found.why}. Use runner_start${runner.topicId ? ' with its topic' : ''}, or give "continue_reason" if this runner has to go on (it holds something a new one would not get).`, 409);
          await store.journal(orchId, { kind: 'choice', chose: 'continue', advice: found.advice, runner: runner.id, ...(found.contextTokens !== undefined && { contextTokens: found.contextTokens }), ...(found.warm !== undefined && { warm: found.warm }), ...(args.continue_reason && { reason: clip(args.continue_reason, 200) }) }).catch(() => {});
        }
        if (runner.topicId) note = await changesNote(orchId, runner);
      }
      // A parked runner, or one that was done and waited, takes a place again with new work.
      if (!occupies(runner)) await roomFor(orchId, (await config(orchId)).effective);
      if (args.impact !== undefined) impactOf(args.impact);
      let taskId = args.task_id === undefined ? undefined : await host.findTask(orchId, args.task_id);
      // New work on no open task never shows on the board (measured: every follow-up of a long session went to the runner that did the first task,
      // after that task had closed, and the board kept showing only the first one). A runner still on an open task (or one never put on a task) takes messages as they are.
      if (taskId === undefined && args.new_task === undefined) {
        const current = runner.taskId && (await store.ledger(orchId)).tasks.find(item => item.id === runner.taskId);
        // Said follow-up first: the message used to offer new_task first, and every merge or fix of a finished result became a card of its own.
        if (current && CLOSED_TASK.includes(current.status)) throw fault('INVALID_INPUT', `This runner's task "${current.title}" is ${current.status}, so this work would not show on the user's board. If it carries on that same work (its merge, a fix or a retry of its result, what the user answered about it), give "task_id": "${current.id}" and its new steps in "steps": a finished task opens again on the same card however long ago it closed, its old steps and its result kept. Only different work gets "new_task" { title, steps }.`);
        // A runner that stopped on its task (task_done blocked, which put the task on waiting as an error) and is told to go on works on that task again:
        // the task is active again, not left showing a stop while the runner works (link ends the wait).
        else if (current && current.status === 'waiting' && current.blockedOn?.kind === 'error') taskId = current.id;
      }
      await host.allow?.(orchId, { agent: runner.agent, account: runner.account });
      // An ended runner is continued like a parked one (lifecycle.js): its conversation is where it stopped.
      const revived = runner.state === 'archived' ? await revive(orchId, runner) : '';
      const budget = await budgetFor(orchId, runner, args);
      // The Artifact tools for a runner that was started without them (runner_start artifact): seen, a runner asked to publish its page could not, and its
      // orchestrator had to publish it in its place. A running Claude CLI takes them without a restart (chat.js setArtifact).
      if (args.artifact === true && runner.agent === 'claude') await host.chat(runner.projectId, runner.chatId)?.setArtifact?.();
      if (args.new_task !== undefined) taskId = (await host.createTask(orchId, { ...newTask(args.new_task), status: 'active' })).task;
      // More of the same work on its task: the new steps go below the old ones, on the same card (the user sees one piece of work, not one card per request).
      if (args.steps !== undefined) { if (args.task_id === undefined) throw fault('INVALID_INPUT', '"steps" adds to the task named by "task_id"; a new task takes its steps in "new_task".'); await host.addSteps(orchId, taskId, args.steps, runner.id); }
      // New work on a task: its steps come with it, numbered for task_step (runner_start does the same).
      const steps = taskId ? await host.stepsText?.(orchId, taskId).catch(() => '') ?? '' : '';
      // Before the runner moves to the task: whether a message about its last one goes along is told by who was on what (words.js).
      await words.bind(orchId, [taskId ?? runner.taskId ?? runner.id], said);
      const linked = taskId ? await host.linkTask(orchId, taskId, runner.id) : undefined;
      // What changed since the runner last read it: the topic (note, above: the understanding and the sessions that ended meanwhile) and the project's notes (here, only when they differ from what it was handed).
      const notes = await host.excerpt?.(runner.root).catch(() => '') ?? '', fresh = seen(notes) !== runner.notesSeen;
      // New work is searched for in the knowledge store as at a start: a new task, or a new round on a task (task_id with the steps it adds; measured 2026-12-13:
      // most later work came this way and none of it was searched). A message without new steps (an answer, a correction) is not.
      const newRound = args.new_task !== undefined || (args.task_id !== undefined && args.steps?.length > 0);
      const knowledge = newRound ? (await config(orchId)).effective.knowledge : undefined;
      const lookupTitle = args.new_task !== undefined ? args.new_task?.title : taskId ? (await store.ledger(orchId)).tasks.find(item => item.id === taskId)?.title : undefined;
      const lookup = knowledge ? await knowledgeLookup(knowledge, lookupQuery(lookupTitle, text), { root: runner.root }).catch(() => null) : null;
      const message = [note, text, steps, knowledge ? lookupLine(knowledge, lookup) : '', fresh && notes ? `${NOTES_CHANGED}\n${notes}` : ''].filter(Boolean).join('\n\n');
      // A runner that rests takes the message as a new turn, which may start its process first (seconds): in the background launch the call returns
      // now and the send goes on outside the orchestrator's turn. A message for a runner that works is quick (its mailbox, or a steer) and stays here.
      const background = launch === 'background' && resting && !options.queued && args.wait !== true, begun = now();
      let how;
      if (!background) how = await deliver(orchId, runner, message, { impact: args.impact, task: taskId ?? runner.taskId });
      else {
        how = 'sent';
        handOver(orchId, runner.id, async () => {
          try { await deliver(orchId, runner, message, { impact: args.impact, task: taskId ?? runner.taskId }); await store.journal(orchId, { kind: 'launch', runner: runner.id, tool: 'runner_send', ms: now() - begun }).catch(() => {}); }
          catch (error) {
            const why = clip(error?.message ?? String(error), 300);
            await store.journal(orchId, { kind: 'launch_failed', runner: runner.id, tool: 'runner_send', ms: now() - begun, why }).catch(() => {});
            waker.note(orchId, runner.id, `runner ${runner.id.slice(0, 8)} "${clip(runner.title, 60)}" did not get the message of your runner_send after the call returned: ${why}. Nothing of it reached the runner: send it again (runner_send) when the cause is fixed, or tell the user in one line when only they can fix it.`);
            throw error;
          }
        });
      }
      if (fresh) await patch(orchId, runner.id, { notesSeen: seen(notes) });
      // New work: what it reported about the last one is no longer its word on this one. A message held for a working runner is not new work yet.
      if (how !== 'queued') await store.mutate(orchId, draft => { const item = draft.runners.find(found => found.id === runner.id); if (item) { delete item.report; item.state = 'live'; } });
      // What it was given to do now (the result card's 맡긴 일): the start's words were shown for every later round of work on the task.
      if (taskId) await patch(orchId, runner.id, { task: clip(text, 400) });
      if (runner.state !== 'live' || taskId || runner.report) host.changed();
      return { runner: runner.id, status: how, ...(taskId && { task: taskId }), ...(budget && { budget }), ...(lookup && { knowledge: lookupStatus(lookup) }), ...(revived && { continued: revived }), ...leftNote(linked?.left ?? []),
        ...(how === 'queued' ? { note: `It works, so ADE did not break into its turn: it reads this in the result of its next task_step or at the start of its next turn, and ADE folds it in as an amendment after ${MAIL.delayMs / 60_000} minutes at the latest. Do not send it again. (impact "stops" goes in at once.)${args.steps !== undefined ? BEHIND_STEPS : ''}` }
          : background ? { note: `ADE is handing it over now (the runner's process starts if it was not running): you are told if that fails, and a later call about this runner waits for it.${args.new_task !== undefined ? ` ${ONE_RUNNER_WHY}` : ''}` }
          : args.new_task !== undefined ? { note: ONE_RUNNER_WHY } : {}) };
    },
    // runner_amend: a change or addition for what a runner is doing now. The same as runner_send for a runner that rests; for one that works it is held in its mailbox.
    async amend(orchId, args) {
      return api.send(orchId, { ...args, impact: impactOf(args.impact) });
    },
    // A job for later (queue.js) is refused now when it could never run: a project that is not the orchestrator's, a runner that does not exist.
    async precheck(orchId, tool, args) {
      if (tool === 'runner_start') {
        const { config: own } = await config(orchId), agent = args.agent === undefined ? 'claude' : args.agent;
        str(args.task, 'task', 20_000);
        if (!AGENTS.includes(agent)) throw fault('INVALID_INPUT', `"agent" must be one of ${AGENTS.join(', ')}.`);
        reasonFor(agent, args, (await config(orchId)).effective.runnerModel?.[agent]);
        budgetArg(args.budget_usd);
        const picked = chatOptions(agent, { model: args.model, effort: args.effort });
        if (picked.error) throw fault('INVALID_INPUT', picked.error);
        if (args.project !== SCRATCH) await projectFolder(args.project, { settings: host.settings(), config: own });
        await host.account(agent, args.account);
        if (args.task_id !== undefined) await host.findTask(orchId, args.task_id);
      } else {
        const runner = await active(orchId, args.runner);
        str(args.message, 'message', 20_000);
        if (args.task_id !== undefined) await host.findTask(orchId, args.task_id);
        if (args.new_task !== undefined) newTask(args.new_task);
      }
    },
    // A range of a runner's conversation, oldest first. `before`: the seq to read back from (from an earlier answer's `more`).
    async read(orchId, args) {
      const runner = await find(orchId, args.runner), limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 40) : 8;
      const events = await eventsOf(runner), upTo = Number.isInteger(args.before) ? events.filter(event => (event.seq ?? 0) < args.before) : events;
      const messages = transcriptTail(upTo, limit), first = messages.length ? upTo.find(event => (event.at ?? 0) === messages[0].at)?.seq : undefined;
      return { runner: runner.id, messages, ...(first !== undefined && first > 1 && { more: { before: first } }) };
    },
    async search(orchId, args, only) {
      const query = str(args.query, 'query', 200).toLowerCase(), limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 50) : 20;
      const runners = only ? (await store.ledger(orchId)).runners.filter(item => only.includes(item.id)) : args.runner === undefined ? (await store.ledger(orchId)).runners : [await find(orchId, args.runner)], hits = [];
      for (const runner of runners) {
        for (const event of await eventsOf(runner)) {
          const text = event.kind === 'user' ? event.text : event.kind === 'message' && event.role !== 'user' ? said(event) : '';
          const at = typeof text === 'string' ? text.toLowerCase().indexOf(query) : -1;
          if (at < 0) continue;
          hits.push({ runner: runner.id, seq: event.seq ?? 0, at: event.at ?? 0, from: event.kind === 'user' ? (event.by || event.text.startsWith('[ADE agent bus') ? 'orchestrator' : 'user') : 'runner', text: clip(text.slice(Math.max(0, at - 120), at + query.length + 180), 320) });
          if (hits.length >= limit) return { hits, cut: true };
        }
      }
      return { hits };
    },
    async stop(orchId, args) {
      const runner = await settled(orchId, args.runner), chat = host.chat(runner.projectId, runner.chatId);
      if (!chat || !['working', 'attention'].includes(chat.state().status)) return { runner: runner.id, status: 'idle' };
      await words.bind(orchId, [runner.taskId ?? runner.id], await words.now(orchId));
      await chat.interrupt();
      return { runner: runner.id, status: 'stopped' };
    },
    // Parked: the session ends, the conversation stays and the runner stays on the board, pinned, for work that comes back to it (lifecycle.js).
    // Ended (`archive`): it leaves the board; its conversation stays and runner_send still continues it.
    async close(orchId, args) {
      const runner = await settled(orchId, args.runner), next = args.archive === true ? 'archived' : 'parked';
      if (working(host.chat(runner.projectId, runner.chatId))) throw fault('CHAT_BUSY', 'This runner is still working. Stop it first (runner_stop) or wait for its turn to end.', 409);
      if (runner.state === 'archived' && next === 'archived') return { runner: runner.id, state: next };
      await patch(orchId, runner.id, { keep: next === 'parked' ? true : undefined });
      await rest(orchId, runner, next);
      return { runner: runner.id, state: next, ...(next === 'parked' && { pinned: true }) };
    },
    async set(orchId, args) {
      const runner = await active(orchId, args.runner), picked = chatOptions(runner.agent, { model: args.model, effort: args.effort });
      if (picked.error) throw fault('INVALID_INPUT', picked.error);
      const reason = reasonFor(runner.agent, args, (await config(orchId)).effective.runnerModel?.[runner.agent]);
      const window = compactArg(args.compact_window, runner.agent), idle = args.idle_compact, asked = budgetArg(args.budget_usd);
      if (args.account !== undefined && (typeof args.account !== 'string' || !args.account.trim())) throw fault('INVALID_INPUT', '"account" must be an account id from usage.');
      if (asked !== undefined && !costed(runner.agent)) throw fault('INVALID_INPUT', `A ${runner.agent} runner reports no cost, so it has no budget.`);
      if (window !== undefined && acp(runner.agent)) throw fault('INVALID_INPUT', `A ${runner.agent} runner has no auto compact window to set. Compact it yourself between tasks (runner_compact).`);
      if (idle !== undefined && typeof idle !== 'boolean') throw fault('INVALID_INPUT', '"idle_compact" must be true or false.');
      if (idle !== undefined && runner.agent !== 'claude') throw fault('INVALID_INPUT', 'Only a claude runner is compacted while idle.');
      if (args.keep !== undefined && typeof args.keep !== 'boolean') throw fault('INVALID_INPUT', '"keep" must be true or false.');
      if (!Object.keys(picked).length && window === undefined && idle === undefined && asked === undefined && args.account === undefined && args.keep === undefined) throw fault('INVALID_INPUT', 'Name what to change: "model", "effort", "account", "compact_window", "idle_compact", "budget_usd", "keep".');
      if (runner.state === 'archived') throw fault('NOT_FOUND', 'That runner has ended. runner_send continues it (its conversation is kept).', 404);
      // Pinned (lifecycle.js): it rests instead of ending once its work is done, for work that comes back to it. Unpinned, it ends when nothing waits for it.
      if (args.keep !== undefined) {
        await patch(orchId, runner.id, { keep: args.keep ? true : undefined });
        await store.journal(orchId, { kind: 'runner_keep', runner: runner.id, keep: args.keep }).catch(() => {});
        host.changed();
        if (!args.keep) api.soon();
        if (!Object.keys(picked).length && window === undefined && idle === undefined && asked === undefined && args.account === undefined) return { runner: runner.id, keep: args.keep };
      }
      // Only an account the user allowed for runners (the same list as a start), whatever the chat's own account chip would take.
      if (args.account !== undefined) await host.account(runner.agent, args.account.trim());
      if (runner.state === 'parked') await roomFor(orchId, (await config(orchId)).effective);
      const chat = await session(runner, { open: true });
      const switched = args.account === undefined ? null : await switchAccount(orchId, runner, chat, args.account.trim());
      if (switched) await patch(orchId, runner.id, { account: switched.account }); // the ledger follows the chat at once: spending rules and runner_send look at it
      if (Object.keys(picked).length) await chat.set(picked);
      if (window !== undefined) await chat.setCompactWindow(window);
      if (idle !== undefined) await chat.setIdleCompact(idle);
      const budget = asked === undefined ? undefined : await grant(orchId, runner, chat, asked);
      const next = await patch(orchId, runner.id, { ...picked, ...(window !== undefined && { compactWindow: window }), ...(idle !== undefined && { idleCompact: idle }), ...(runner.state === 'parked' && { state: 'live' }) });
      if (reason) await store.journal(orchId, { kind: 'decision', text: `${runner.title}: ${picked.model ?? ''} ${picked.effort ?? ''}`.replace(/\s+/g, ' ').trim() + ` (${reason})`, ...(runner.taskId && { task: runner.taskId }) });
      host.changed();
      return { runner: runner.id, model: chat.state().model ?? null, effort: chat.state().effort ?? null, ...(switched && { account: switched.account, ...(switched.was !== switched.account && { was: switched.was }), accountNote: switched.note }), ...compactView(next),
        ...(budget && { budget, note: 'The budget counts from now. A runner that was stopped by its budget takes work again: runner_send.' }),
        ...(window !== undefined && { note: 'The window holds from the runner\'s next start: ADE restarts its agent once it is quiet, the conversation stays.' }) };
    },
    // runner_compact: the runner summarizes its conversation now. It is a turn of the runner: its orchestrator is told when it ends.
    async compact(orchId, args) {
      const runner = await active(orchId, args.runner);
      if (runner.state === 'archived') throw fault('NOT_FOUND', 'That runner has ended: there is nothing to compact. runner_send continues it.', 404);
      if (!(runner.turns > 0)) throw fault('INVALID_INPUT', 'This runner has not finished a turn yet: there is nothing to compact.');
      if (runner.state === 'parked') await roomFor(orchId, (await config(orchId)).effective);
      await host.allow?.(orchId, { agent: runner.agent, account: runner.account }); // a compact spends too
      const chat = await session(runner, { open: true }), before = chat.state().contextTokens ?? null;
      if (['working', 'attention'].includes(chat.state().status)) throw fault('CHAT_BUSY', 'This runner is working. Compact it between tasks, once its turn has ended.', 409);
      compactAsked.add(runner.id);
      await chat.send('/compact', [], { by: 'ade' });
      if (runner.state !== 'live') { await patch(orchId, runner.id, { state: 'live' }); host.changed(); }
      return { runner: runner.id, compacting: true, ...(before !== null && { contextTokens: before }), note: 'You are told when it is done; overview then shows the size before and after ("lastCompact").' };
    },

    // The runners as the board draws them: where each stands, without asking Git (the board is read often).
    async brief(orchId) {
      const ledger = await store.ledger(orchId), waiting = await host.waiting?.(orchId) ?? { byRunner: new Map() };
      return ledger.runners.map(runner => {
        const chat = host.chat(runner.projectId, runner.chatId), state = chat?.state(), digest = chat ? digestEvents(chat.storedEvents()) : null, last = digest?.lastAnswer, asked = waiting.byRunner.get(runner.id);
        return { id: runner.id, title: runner.title, task: runner.task, state: runner.state, status: chat ? shownStatus(state) : 'closed', agent: runner.agent, model: state?.model ?? runner.model ?? null, effort: state?.effort ?? runner.effort ?? null,
          projectId: runner.projectId, chatId: runner.chatId, root: runner.root, cwd: state?.worktreeInfo?.path || state?.cwd || runner.cwd, turns: runner.turns ?? 0, costUsd: spentBy(runner, state), startedAt: runner.startedAt,
          // The account it runs on (the chat's own, which can be switched), so the status bar names the accounts in use.
          ...((state?.account?.id ?? runner.account) && { account: state?.account?.id ?? runner.account }),
          ...(digest && loginPending(digest, state?.account?.id ?? runner.account) && state?.status !== 'working' && { loginRequired: true }),
          ...(runner.adopted && { adopted: true }), ...(runner.detached && { detached: true }), ...(runner.keep && { keep: true }),
          // An ended runner's worktree that stayed because it holds work that would be lost, and why (lifecycle.js).
          ...(runner.worktreeKept && { worktreeKept: runner.worktreeKept }),
          // 쉬거나 닫힌 때: 쉬는 러너가 언제 종료되는지(sweep의 keepDays) 화면이 셀 수 있게.
          ...(runner.closedAt && { closedAt: runner.closedAt }),
          ...(runner.lastTurnAt && { lastTurnAt: runner.lastTurnAt }), ...(runner.taskId && { taskId: runner.taskId }), ...(state?.contextTokens !== undefined && { contextTokens: state.contextTokens }), ...(usedTokens(state?.tokens) ?? usedTokens(runner.tokens) ? { tokens: usedTokens(state?.tokens) ?? usedTokens(runner.tokens) } : {}),
          ...(last && { lastLine: clip(last.text.split('\n').find(line => line.trim()) ?? '', 200) }), ...(working(chat) && liveLines.line(key(runner.projectId, runner.chatId)) && { liveLine: liveLines.line(key(runner.projectId, runner.chatId)) }), ...(asked && { asked }), ...(state?.liveTasks?.length && { subagents: state.liveTasks.length, agents: liveSubagents(chat.storedEvents(), state.liveTasks) }), ...(chat && { approvals: chat.replay(Number.MAX_SAFE_INTEGER).approvals?.length ?? 0 }),
          ...(runner.report && { report: { status: runner.report.status, summary: runner.report.summary, at: runner.report.at } }),
          // `compactAt`: where its context is compacted by itself, when that is below the model's own window (Claude says so itself; a codex window is taken as set).
          ...(runner.compactWindow !== undefined && { compactWindow: runner.compactWindow }), ...(compactAt(runner, state) && { compactAt: compactAt(runner, state) }),
          ...(runner.compactions?.length && { compactions: runner.compactions.length, lastCompact: runner.compactions.at(-1) }), ...swapView(runner) };
      });
    },
    // The window reads a runner's conversation (RunnerDrawer.tsx): the runner's project must be open here for a chat pane to ask for the chat.
    async view(orchId, runnerId) {
      const runner = await find(orchId, runnerId), project = await host.project(runner.root);
      return { runner: runner.id, projectId: project.id, chatId: runner.chatId };
    },
    // ...and is done reading. A runner that holds no session of its own gets none from having been read; a project a window has open keeps what it shows.
    async rest(orchId, runnerId) {
      const runner = await find(orchId, runnerId), project = host.projectById(runner.projectId), chat = host.chat(runner.projectId, runner.chatId);
      if (runner.state === 'live' || !project?.headless || (chat && ['working', 'attention'].includes(chat.state().status))) return {};
      await host.closeChat(project, runner.chatId, { forget: false });
      return {};
    },
    // A runner's session for what ADE itself has to tell it (the user's answer to its question, inbox.js): a parked runner is continued, a retired one is gone.
    async chatOf(orchId, runnerId) {
      const runner = (await store.ledger(orchId)).runners.find(item => item.id === runnerId);
      if (!runner || runner.state === 'archived') return null;
      const chat = await session(runner, { open: true });
      if (runner.state !== 'live') { await patch(orchId, runner.id, { state: 'live' }); host.changed(); }
      return chat;
    },

    // ---- what the server tells this module ----
    // Every chat event passes here; only a runner's turn ending is acted on.
    onChatEvent(projectId, chatId, event) {
      const mine = byChat.get(key(projectId, chatId));
      if (mine) liveLines.take(key(projectId, chatId), event, () => { const state = host.chat(projectId, chatId)?.state(); return state?.worktreeInfo?.path || state?.cwd || ''; });
      // Another agent's message reached an orchestrator over the agent bus (the user reads the board, not that chat): it is written down in the journal
      // (who sent it and how long it was, never its words), so a message between orchestrators never passes without a trace.
      if (!mine && (event?.kind === 'user' || (event?.kind === 'steer' && event.phase === 'queued')) && event.by === 'plugin' && typeof event.text === 'string' && event.text.startsWith('[ADE agent bus')) {
        const own = host.chat(projectId, chatId);
        if (own?.role?.() === 'orchestrator' && own.orch?.()) {
          const head = /chat id ([^\s,]+?)(?: \(session [^\s)]+\))?(?:,|\.)\n/.exec(event.text), peer = head && host.chat(projectId, head[1]);
          void store.journal(own.orch(), { kind: 'bus_in', from: head?.[1] ?? '', ...(peer?.role?.() && { fromRole: peer.role() }), chars: event.text.length }).catch(() => {});
        }
        return;
      }
      // The first output of a session that went first through the start gate (a text, a tool call): its prefix is in the cache now.
      if (mine && (event?.kind === 'delta' ? event.phase !== 'compacting' : event?.kind === 'message' ? event.role !== 'user' : event?.kind === 'result')) gate.output(key(projectId, chatId));
      // A compaction is written down (its size before and after is what the next "go on, compact or retire" decision is made from).
      if (mine && event?.kind === 'compact') {
        const record = { at: now(), trigger: typeof event.trigger === 'string' ? event.trigger : 'auto', pre: Number.isFinite(event.preTokens) ? event.preTokens : null, post: Number.isFinite(event.postTokens) ? event.postTokens : null };
        void patch(mine.orchId, mine.runnerId, item => ({ compactions: [...(item.compactions ?? []).slice(1 - COMPACTIONS), record] }))
          .then(runner => runner && store.journal(mine.orchId, { kind: 'compact', runner: mine.runnerId, trigger: record.trigger, pre: record.pre, post: record.post })).then(() => host.changed()).catch(() => {});
        return;
      }
      // The orchestrator's own turn ended: the notices that waited for it go out after a short grace (WAKE.userFirstMs). What the user queued while
      // the turn ran (the composer sends it when it sees the turn end) goes first: a notice that won the race used to put the user's words behind a
      // turn of its own (feedback #60). A turn the user's message opened holds the notices again (noticeHeld) until it ends.
      if (!mine && event?.kind === 'result') {
        const own = host.chat(projectId, chatId);
        if (own?.role?.() === 'orchestrator' && own.orch?.()) { const orchId = own.orch(), timer = setTimer(() => void waker.flush(orchId).catch(() => {}), WAKE.userFirstMs); timer?.unref?.(); void swapStart(orchId, own).catch(() => {}); }
        return;
      }
      // The agent did not take the model its orchestrator named and runs on its default (effort too). Told at once, not at the end of a long turn on the
      // wrong model. Seen: "grok-4.7-medium" (effort written into the name) ran a whole task as "grok-4.7" at the default effort, and nobody knew.
      if (mine && event?.kind === 'model_rejected') {
        void patch(mine.orchId, mine.runnerId, { model: undefined, effort: undefined }).then(runner => {
          if (!runner) return;
          const using = host.chat(projectId, chatId)?.state().model;
          waker.note(mine.orchId, runner.id, `runner ${runner.id.slice(0, 8)} "${clip(runner.title, 60)}" (${runner.agent}): its agent did not take the model "${clip(event.model ?? '', 80)}" and works on ${using ? `"${clip(using, 80)}"` : 'its default model'} at the default effort. Model names are the agent's own ids; effort is never part of one. If that model matters, stop it and start again with a model the agent lists; otherwise let it go on.`);
          host.changed();
        }).catch(() => {});
        return;
      }
      if (!mine || event?.kind !== 'result') return;
      void turnEnd(mine, projectId, chatId, event).catch(() => {});
    },
    // Called now and then while runners are live: one that works but has said nothing for the stall time is reported once.
    async tick() {
      const minutes = host.settings().stallMinutes;
      await followAll().catch(() => {});
      for (const [id, mine] of byChat) {
        const [projectId, chatId] = id.split('\0'), chat = host.chat(projectId, chatId);
        if (chat?.state().status === 'idle') {
          // Mail a turn's end did not carry (the turn failed or was stopped, or the server restarted) goes out once it has waited the delay.
          const runner = (await store.ledger(mine.orchId).catch(() => null))?.runners.find(item => item.id === mine.runnerId);
          if (runner && !runner.adopted) await flushMail(mine.orchId, runner, { force: true }).catch(() => {});
          // The background work a runner waited for is over and no turn of it followed (it was stopped, or its tasks were given up on): the end
          // that was kept back is told now, as it would have been.
          const kept = waitsOwn.get(mine.runnerId);
          if (kept && !chat.state().liveTasks?.length) {
            waitsOwn.delete(mine.runnerId);
            if (chat.storedEvents().findLast(event => event.kind === 'result')?.at === kept.at) await turnEnd(mine, projectId, chatId, kept, { held: true }).catch(() => {});
          }
          await idleReminder(mine, chat, minutes).catch(() => {}); continue;
        }
        if (!chat || chat.state().status !== 'working') continue;
        const events = chat.storedEvents(), lastAt = events.at(-1)?.at ?? 0;
        if (!lastAt || stalled.get(mine.runnerId) === lastAt) continue;
        // The same time the board's flag uses (judge): a runner that waits for a tool gets longer, and the notice names the tool.
        const stall = stallOf(digestEvents(events), { now: now(), stallMinutes: minutes });
        if (!stall) continue;
        stalled.set(mine.runnerId, lastAt);
        const runner = (await store.ledger(mine.orchId).catch(() => null))?.runners.find(item => item.id === mine.runnerId);
        if (!runner) continue;
        const quiet = Math.round((now() - lastAt) / 60_000), toolFor = stall.tool ? Math.round((now() - stall.tool.since) / 60_000) : 0;
        const head = `runner ${runner.id.slice(0, 8)} "${clip(runner.title, 60)}" has been working without any output for ${quiet} minutes.`;
        waker.note(mine.orchId, runner.id, stall.tool
          ? `${head} It is waiting for the tool "${stall.tool.name}", which has been running for ${toolFor} minutes; a long command (a server login, a build, a test run) can take that long, so it may be fine. Read its last messages only if you doubt it.`
          : `${head} It may be stuck: read its last messages before deciding.`);
        host.changed([{ kind: 'failed', orchId: mine.orchId, title: (await store.get(mine.orchId))?.title ?? '', runner: runner.title, reason: 'stalled',
          detail: stall.tool ? `${stall.tool.name} 도구가 ${toolFor}분째 실행 중입니다. 오래 도는 도구일 수 있습니다.` : String(quiet) }]);
      }
    },
    // Runners whose work is over end (lifecycle.js), checked at the start of the server, every hour and soon after the board changes (a task closed):
    //   a parked runner nothing comes back to any more (its task closed since, the plan for it went), and every parked runner after the keep time
    //   (`runners.keepDays`): its conversation stays to be read, searched and continued, it only leaves the board;
    //   a live runner that reported done, or ended a turn with no open task, and sat idle (its turn's end could not park it): it ends or is parked the same way;
    //   an ended runner's worktree that was not tidied yet, or was kept for work that would be lost (looked at again: it may be pushed by now).
    // What an older version left (runners parked for days after their task closed) is settled by the first sweep of this one.
    // `wait`: return only when the worktrees it found are tidied too (tests); the server's start does not wait for them.
    async sweep({ wait = false } = {}) {
      let changed = false;
      for (const entry of await store.list()) {
        if (entry.archivedAt) continue;
        const keepMs = effective(host.settings(), await store.config(entry.id)).runners.keepDays * 86_400_000;
        const ledger = await store.ledger(entry.id), queued = await queuedFor(entry.id);
        for (const runner of ledger.runners) {
          if (runner.state === 'parked') {
            const old = now() - (runner.closedAt ?? runner.lastTurnAt ?? runner.startedAt ?? now()) >= keepMs;
            if (!old && keepReason(runner, { tasks: ledger.tasks, queued })) continue;
            await patch(entry.id, runner.id, { state: 'archived' });
            await store.journal(entry.id, { kind: 'runner_close', runner: runner.id, state: 'archived', by: old ? 'keep' : 'ended' });
            await host.retired?.(entry.id, runner.id);
            void tidy(entry.id, runner.id);
            changed = true;
          } else if (runner.state === 'live') {
            const chat = host.chat(runner.projectId, runner.chatId);
            // Over: it reported done, or it ended a turn and has no open task (its task_done never arrived, seen when all three of a runner's tries fell
            // in a server restart, and the orchestrator closed the task instead; or the task was closed or removed since). Such a runner stayed live
            // for days: it held a place, and once its closed task was removed the board showed it as a card of its own, waiting (topics.ts subState).
            const task = runner.taskId ? ledger.tasks.find(item => item.id === runner.taskId) : null;
            const over = runner.report?.status === 'done' || (Boolean(runner.lastTurnAt) && !(task && OPEN_TASK.includes(task.status)));
            if (runner.adopted || !over || !chat || working(chat) || chat.busy?.() || chat.replay?.().approvals?.length) continue;
            if (now() - (runner.lastTurnAt ?? runner.report?.at ?? runner.startedAt ?? now()) < IDLE_DONE_MS) continue;
            if ((await host.waiting?.(entry.id))?.byRunner.get(runner.id)) continue;
            await rest(entry.id, runner, keepReason(runner, { tasks: ledger.tasks, queued }) ? 'parked' : 'archived', 'idle');
          } else if (runner.state === 'archived' && !runner.adopted && !runner.detached && (!runner.tidiedAt || (runner.worktreeKept && now() - runner.tidiedAt >= RECHECK_KEPT_MS))) void tidy(entry.id, runner.id);
        }
      }
      if (changed) host.changed();
      if (wait) await tidying;
    },
    // A task closed or a plan changed: the runners that ended with it leave the board soon after, not at the next hourly sweep.
    soon() {
      if (sweepTimer) return;
      sweepTimer = setTimeout(() => { sweepTimer = null; void api.sweep().catch(() => {}); }, 30_000);
      sweepTimer.unref?.();
    },
    // The orchestrator's own limits, changed because the user told it to (the window changes them with `orch/config/set`).
    async limits(orchId, args) {
      const { effective: rules } = await config(orchId), next = { ...rules.runners };
      for (const [arg, key, max] of [['max_active', 'maxActive', LIMITS.maxActive], ['keep_days', 'keepDays', LIMITS.keepDays]]) {
        if (args[arg] === undefined) continue;
        if (!Number.isInteger(args[arg]) || args[arg] < 1 || args[arg] > max) throw fault('INVALID_INPUT', `"${arg}" must be a whole number from 1 to ${max}.`);
        next[key] = args[arg];
      }
      if (next.maxActive !== rules.runners.maxActive || next.keepDays !== rules.runners.keepDays) {
        await store.setConfig(orchId, { runners: next });
        await store.journal(orchId, { kind: 'runner_limits', maxActive: next.maxActive, keepDays: next.keepDays });
        host.changed();
        // More places: the starts that wait for one run now, not at their next look (queue.js waitForSlot).
        if (next.maxActive > rules.runners.maxActive) void Promise.resolve(host.slotFreed?.(orchId)).catch(() => {});
      }
      return { max_active: next.maxActive, keep_days: next.keepDays, live: await taken(orchId) };
    },
    live: () => byChat.size,
    // After a start of the server: every orchestrator's chat and its live runners are opened again (an agent a previous server left running is picked up by
    // its chat), and one whose project folder is gone is parked.
    async recover() {
      for (const entry of await store.list()) {
        if (entry.archivedAt) continue;
        // The orchestrator's own chat too: a tool call or a notice must find it without a window having looked at the list first.
        await host.orchestratorChat(entry.id).catch(() => {});
        await mailbox.rearm(entry.id).catch(() => {}); // what was held when the server stopped is still held
        const kept = host.settings().contextMode === 'off' ? null : (await store.ledger(entry.id)).notices; // and so is what was to be told to the orchestrator
        if (kept) waker.restore(entry.id, kept);
        for (const runner of (await store.ledger(entry.id)).runners) {
          if (runner.state !== 'live') continue;
          try { await session({ ...runner, orchId: entry.id }, { open: true }); }
          catch { await patch(entry.id, runner.id, { state: 'parked', closedAt: now() }).catch(() => {}); continue; }
          // A turn that ended while no server listened (the agent finished in the pty-host meanwhile) is handled now, not never.
          await catchUp(entry.id, { ...runner, orchId: entry.id }).catch(() => false);
        }
      }
    },
    // The orchestrator is deleted: its runners' sessions end and their conversations go with it.
    async drop(orchId) {
      waker.forget(orchId); mailbox.drop(orchId);
      for (const runner of (await store.ledger(orchId).catch(() => ({ runners: [] }))).runners) {
        byChat.delete(key(runner.projectId, runner.chatId)); stalled.delete(runner.id);
        if (runner.adopted) { await letGo(runner).catch(() => {}); continue; } // the user's own conversation stays
        const project = host.projectById(runner.projectId) ?? await host.project(runner.root).catch(() => null);
        if (project) await host.closeChat(project, runner.chatId, { forget: true }).catch(() => {});
      }
    },
    // The user hands a chat of theirs to the orchestrator (orch/promote): it goes on in its tab as a runner, its id is the chat's (the runner tools find it by
    // that), and a task on the board says what it works on. Their click is the consent: its project joins the orchestrator's. Grok Build takes no role yet.
    async adopt(orchId, { projectId, chatId, title } = {}) {
      await config(orchId);
      const project = host.projectById(projectId), chat = host.chat(projectId, chatId);
      if (!project || !chat) throw fault('NOT_FOUND', '채팅을 찾을 수 없습니다.', 404);
      if (project.internal) throw fault('FORBIDDEN', '이 채팅은 넘길 수 없습니다.', 403);
      if (chat.role()) throw fault('INVALID_INPUT', chat.orch() === orchId ? '이미 이 오케스트레이터의 러너입니다.' : '이미 다른 오케스트레이터에 속한 채팅입니다.', 409);
      if (!['claude', 'codex'].includes(chat.agent)) throw fault('INVALID_INPUT', '이 채팅은 아직 오케스트레이터에 넘길 수 없습니다.', 409);
      const state = chat.state(), digest = digestEvents(chat.storedEvents());
      const name = clip(typeof title === 'string' && title.trim() ? title : state.chatTitle || digest.requests.at(-1)?.text || '채팅', 80);
      await host.grant?.(orchId, project.root).catch(() => {});
      await chat.setRole('runner', orchId, { adopted: true });
      await guard(orchId, chat);
      const runner = { id: chatId, orchId, chatId, projectId, root: project.root, cwd: state.worktreeInfo?.path || state.cwd || project.root, agent: chat.agent, model: state.model ?? null, effort: state.effort ?? null,
        ...(chat.accountId?.() && { account: chat.accountId() }), title: name, task: clip(digest.requests.at(-1)?.text ?? name, 400), state: 'live', startedAt: now(), turns: 0, costUsd: Number.isFinite(state.costUsd) ? state.costUsd : 0, adopted: true };
      await store.mutate(orchId, draft => { draft.runners = [...draft.runners.filter(item => item.id !== chatId), runner]; });
      byChat.set(key(projectId, chatId), { orchId, runnerId: chatId });
      // A chat at rest whose last turn ended well and asks nothing has done what it was asked: its task is put on the board as done (seen with a real
      // run: the answered chat's task stayed "active" and the orchestrator left it so). One still at work, asking or telling the user to do something, failed or stopped stays open.
      const answered = !working(chat) && digest.turn?.state === 'done' && Boolean(digest.lastAnswer) && !awaitsUser(digest.lastAnswer.text) && judge({ status: state.status, digest, git: null, approvals: chat.replay?.().approvals?.length ?? 0 }).length === 0;
      const task = (await host.createTask(orchId, { title: name, status: answered ? 'done' : 'active', ...(answered && { summary: clip(digest.lastAnswer.text.split('\n').find(line => line.trim()) ?? '', 300) }) }, { quiet: true })).task;
      await host.linkTask(orchId, task, chatId, { reopen: false });
      await store.journal(orchId, { kind: 'runner_adopt', runner: chatId, project: project.root, agent: chat.agent });
      host.changed();
      return { runner: chatId, task, title: name, working: working(chat), answered, requests: digest.requests.slice(-8) };
    },
    // The user takes a handed-over chat back: it is an ordinary chat again, the board keeps it as retired, and the orchestrator is told.
    async detach(orchId, runnerId) {
      const runner = await find(orchId, runnerId);
      if (!runner.adopted) throw fault('INVALID_INPUT', '오케스트레이터가 만든 러너는 뗄 수 없습니다. 보드에서 정리하세요.', 409);
      byChat.delete(key(runner.projectId, runner.chatId)); stalled.delete(runner.id); liveLines.forget(key(runner.projectId, runner.chatId));
      await letGo(runner);
      await patch(orchId, runner.id, { state: 'archived', closedAt: now(), detached: true });
      await host.released?.(orchId, runner.id);
      await store.journal(orchId, { kind: 'runner_detach', runner: runner.id });
      waker.note(orchId, runner.id, `The user took the chat "${clip(runner.title, 60)}" (runner ${runner.id.slice(0, 8)}) back: it is no longer your runner. Bring its task up to date.`);
      host.changed();
      void Promise.resolve(host.slotFreed?.(orchId)).catch(() => {});
      return { runner: runner.id };
    },
    // Orchestrator V2 takes over what V1 had open (desk/from-v1.js): the runner is one of the user's own chats from now on, whoever made it. `detached` keeps it from
    // being tidied away or given work if V1 is turned on again. Nobody is told: V1 is off by then. Its chat has to be open, or its role stays in its record.
    async release(orchId, runnerId) {
      const runner = await find(orchId, runnerId), chat = host.chat(runner.projectId, runner.chatId);
      byChat.delete(key(runner.projectId, runner.chatId)); stalled.delete(runner.id); liveLines.forget(key(runner.projectId, runner.chatId));
      await letGo(runner, chat);
      if (runner.budget) await chat?.setLimit?.(null).catch(() => {}); // the budget was the orchestrator's check on it
      await patch(orchId, runner.id, { state: 'archived', closedAt: now(), detached: true });
      await host.released?.(orchId, runner.id);
      await store.journal(orchId, { kind: 'runner_detach', runner: runner.id, by: 'v2' });
    },
    isRunner: (projectId, chatId) => byChat.has(key(projectId, chatId)),
    // The runners at work now (a turn under way, or one that waits on an approval): a task none of them is on is not in progress (blocked.js sweep).
    async busy(orchId) {
      const ledger = await store.ledger(orchId);
      // One that ended its turn to wait for its own background work is at work too: that work starts its next turn.
      return new Set(ledger.runners.filter(runner => { const chat = runner.state === 'live' ? host.chat(runner.projectId, runner.chatId) : null; return working(chat) || Boolean(chat?.state().liveTasks?.length); }).map(runner => runner.id));
    },
    // The amendments a runner reads in the result of its task_step (ledger.js).
    mailAtStep: caller => mailbox.forStep(caller.orch, caller.chatId),
    waker, mailbox
  };

  // ---- the orchestrator's tools ----
  const runnerArg = { type: 'string', description: 'A runner id from overview (or its first 4+ characters).' };
  const tool = (name, description, properties, required, run, annotations) => defineTool({ name, roles: ['orchestrator'], description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, ...(annotations && { annotations }), run: (caller, args) => run(caller.orch, args) });
  tool('overview', 'Your runners and where each stands: what it works on, its status and flags (approval, question, stalled, limit, login_required, error, uncommitted, unpushed), its account, last words, turns and cost, "asked" when it waits for the answer of the user to a question (the user sees it; never answer for them), plus the projects you may use and how many more runners may be live. Also your ledger: the open tasks with their steps, the last closed ones, your latest decisions. Look here before starting a runner, when a notice arrives, and after this chat was compacted or restarted.', {}, [], async orchId => fitOverview(await api.overview(orchId)), { readOnlyHint: true });
  tool('runner_start', `Start a runner: a new AI agent chat in a project folder, with the task as its first message. ADE adds the verified header (that you are its orchestrator, what it may do with finished work, the user's own recent words). The task must be complete in itself: the runner has none of your context. A runner works in its one project: work across several repositories gets one runner in each, on the same task. You are told when its turn ends. agent: ${AGENTS.join(', ')} (grok is Grok Build). model: claude takes opus, sonnet, haiku or a full id; codex and grok a model id as the agent lists it, never with the effort in it. effort: ${EFFORTS.join(', ')} (grok takes the levels their model offers). Omit model and effort for the user's runner default (overview limits.runnerDefault); opus, xhigh, max and anything stronger than that default need a "reason". Every claude runner starts with a budget (codex and grok report no cost, so they have none; budget_usd: the dollars its work may cost from now on, default ${BUDGET.start}): when it is spent ADE stops the runner and tells you how much went, and you decide. Put it on a task: new_task { title, steps } makes the task in the same call, task_id names one that exists (with "steps" to add for this work; a finished one opens again); the runner gets the steps and marks them itself. Parts of a request that do not depend on each other go to separate runners (one runner_start each, in the same turn); when you give them to one runner, tell the user why in your reply. The call returns once the runner and its task are on the board (and the knowledge store answered): ADE hands the task over after it (the start gate, the agent's process, its worktree), so the answer says starting: true and "worktree" may be true before its path is known; a hand-over that fails reaches you as a notice, and a later call about that runner waits for it. wait: true returns only after the hand-over, as before.`,
    { project: { type: 'string', description: 'Absolute path of the project folder (one you may use, see overview), or "scratch" for work that belongs to no project (mail, wiki, trackers, research): a folder of your own, with the user\'s tools.' }, task: { type: 'string', description: 'What to do, what done looks like, what evidence belongs in the report.' }, title: { type: 'string', description: 'A short name for the board (default: the start of the task).' },
      worktree: { type: 'boolean', description: 'true: the runner gets its own git worktree and branch (several runners editing one light repository at once). Default false: it works in the project folder itself (a heavy project, or one runner). The user may have fixed a project to always or never (projects_find, notes_read); that wins.' },
      add_dirs: { type: 'array', items: { type: 'string' }, description: `Up to ${ADD_DIRS} more folders the runner may write in (absolute paths inside your projects), for work that spans projects. Not for grok.` },
      artifact: { type: 'boolean', description: 'true: Artifact tools (publish pages), about 13k tokens a request. Only when the task needs them; a result the user wants as a page the runner publishes itself. ADE puts every page a runner or you publish on its task\'s card.' },
      agent: { type: 'string', enum: AGENTS }, model: { type: 'string' }, effort: { type: 'string', enum: EFFORTS }, account: { type: 'string', description: 'An account id from usage (default: the one new chats start on).' }, compact_window: { type: 'integer', description: 'The runner\'s auto compact window in tokens (default: the user\'s setting), or 0 to turn auto compact off for one large task. Not for grok.' }, task_id: { type: 'string', description: 'The task of the board this runner works on (an id from task_upsert or overview). A finished task opens again, however long ago it closed.' }, steps: { type: 'array', items: { type: 'string' }, description: 'With task_id: the steps this work adds below the task\'s old ones.' }, topic: { type: 'string', description: 'The topic this work belongs to (an id or name from overview "topics"; a name that matches none makes a new topic). The runner starts from what is understood about the topic instead of from nothing. Default: the topic of the task. Give the same topic to work on the same subject, a new name for a new one.' },
      new_task: { type: 'object', description: 'A new task for the board, made in this same call: a short title and its steps (texts).', properties: { title: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } }, required: ['title'], additionalProperties: false },
      base: { type: 'string', description: 'With its own worktree: the branch it starts from (default: the repository\'s default branch, fetched first), or "current" for the commit the project folder is on.' },
      wait: { type: 'boolean', description: 'true: return only once the runner has its task (its process started, its worktree made). Default: return at once; a failed hand-over is told as a notice.' },
      reason: { type: 'string', description: 'Why this task needs opus, effort xhigh or max, or more than the user\'s runner default (one line). Required for those.' }, budget_usd: { type: 'number', description: 'Dollars this work may cost from now on, subagents included (default: the budgetStart of overview). Start short, about what you expect the first stretch to cost; when it is spent you are told and decide to give more.' } }, ['project', 'task'], (orchId, args) => api.start(orchId, args));
  tool('runner_send', 'Send a runner more work, an answer or a correction. New work goes on a task: task_id names the one it carries on, with the steps this work adds in "steps" (also a finished task, however long ago: a merge, a fix or a retry of its result, the next round of the same subject opens again on the same card, its old steps and result kept), new_task makes one for different work in the same call; a runner whose task is closed takes nothing without either. A parked or ended runner is continued (its conversation is kept; one whose worktree was removed when it ended gets a new one). overview shows, for a runner that rests, advice "continue" or "fresh" with its reason (the size of its conversation, how long its prompt cache lasts): new work goes to the runner the advice favors, and a fresh runner on the same topic starts from its layers. A runner that works is not broken into: the message waits in its mailbox and it reads it in the result of its next task_step or at the start of its next turn (status "queued"; for a project the user switched to contextMode off it is folded into the running turn as before, except for a grok runner, which takes no message mid-turn: wait for its turn to end). For something meant for what it is doing now use runner_amend. A new_task for a runner that works is refused without "wait_reason": work that does not need what it is finishing starts on a runner of its own (runner_start) instead of waiting behind it. A message for a runner that rests returns at once (status "sent") while ADE hands it over (its process starts if it was not running); a hand-over that fails reaches you as a notice. wait: true returns only after it.', { runner: runnerArg, message: { type: 'string' }, impact: { type: 'string', enum: IMPACT, description: 'Only for a runner that works: adds (default), changes or stops (see runner_amend).' }, task_id: { type: 'string', description: 'Put the runner on this task of the board: the task the work carries on. A finished one (to merge or fix its result, or more of the same subject) is opened again here however long ago it closed, so give its id instead of new_task.' }, steps: { type: 'array', items: { type: 'string' }, description: 'With task_id: the steps this work adds below the task\'s old ones (each a short label).' },
    new_task: { type: 'object', description: 'Different work: a task for the board made in this same call, a short title and its steps (texts). Not for a follow-up of the runner\'s own task (its merge, a fix of its result): that is task_id. It joins the runner\'s topic.', properties: { title: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } }, required: ['title'], additionalProperties: false }, budget_usd: { type: 'number', description: 'Dollars this work may cost from now on, subagents included. Without it a runner that has no budget gets the default, and one that spent its own takes nothing until you raise it (here or with runner_set).' },
    wait_reason: { type: 'string', description: 'Only with new_task for a runner that works: what this work needs from what the runner is finishing (or that it is a few minutes on the same thing, or that the project folder is shared without worktrees), so that it waits behind it instead of starting on a runner of its own.' },
    artifact: { type: 'boolean', description: 'true: give a claude runner the Artifact tools (publish pages) from now on, as runner_start artifact does. Only when the work needs them.' },
    wait: { type: 'boolean', description: 'true: return only once a runner that rests has taken the message. Default: return at once; a failed hand-over is told as a notice.' },
    continue_reason: { type: 'string', description: 'Why this runner goes on with new work although overview says advice "fresh" for it (what it holds that a new runner would not get). In contextMode pack that advice is otherwise followed: the call is refused.' } }, ['runner', 'message'], (orchId, args) => api.send(orchId, args));
  tool('runner_amend', `Change or add to what a runner is doing now, without breaking into it. A runner that works reads the amendment in the result of its next task_step, or at the start of its next turn, and ADE folds it into the running turn after ${MAIL.delayMs / 60_000} minutes unread, framed as an amendment that cancels nothing. Never send it twice. impact: adds (more for the same work), changes (a different direction for what it is doing), stops (stop something: it goes in at once). Use it when the user's new words concern work a runner has under way; independent work goes to a new runner (runner_start) instead, and a runner that rests is simply continued (this then does what runner_send does).`,
    { runner: runnerArg, message: { type: 'string', description: 'What changes, complete in itself, as the runner will read it, with the user\'s words when they decide it.' }, impact: { type: 'string', enum: IMPACT }, budget_usd: { type: 'number' } }, ['runner', 'message', 'impact'], (orchId, args) => api.amend(orchId, args));
  tool('runner_read', 'Read a runner\'s conversation: the last messages (what it was sent and what it answered), oldest first. limit: 1 to 40 (default 8). before: read further back, from the "more" of an earlier answer.', { runner: runnerArg, limit: { type: 'integer' }, before: { type: 'integer' } }, ['runner'], (orchId, args) => api.read(orchId, args), { readOnlyHint: true });
  tool('knowledge_find', `Search the user's knowledge store (overview "knowledge") before you pick a runner's agent, model or effort: ask what the store says about that kind of work, e.g. "which model for image generation" or "model choice for a refactor across files". It is the same lookup runner_start runs for a started runner, but now, while you can still choose. A line starting "모델 선택 참고" is the store's own view of which agent or model fits the task and how sure it is.`, { query: { type: 'string', description: 'One sentence: the kind of work and what you are deciding.' } }, ['query'], async (orchId, args) => {
    const rules = (await config(orchId)).effective, found = await knowledgeLookup(rules.knowledge, lookupQuery('', args.query), { models: true }).catch(() => null);
    return found ? lookupView(found) : { status: 'none', why: 'No knowledge store with a find command is set (overview "knowledge" is absent).' };
  }, { readOnlyHint: true });
  tool('runner_search', 'Find text in your runners\' conversations (one runner, or all of them, parked and retired included). Returns the matching passages with the runner and position; read around one with runner_read.', { query: { type: 'string' }, runner: runnerArg, limit: { type: 'integer' } }, ['query'], (orchId, args) => api.search(orchId, args), { readOnlyHint: true });
  tool('runner_stop', 'Interrupt a runner\'s running turn. Its conversation and its work so far stay; send it what to do next.', { runner: runnerArg }, ['runner'], (orchId, args) => api.stop(orchId, args));
  tool('task_topic', 'Put a task under another topic: the card it shows in on the user\x27s screen. Use it when a task sits under a topic it does not belong to (a topic whose name says something else); a name that matches no topic makes a new one. The task\x27s runners keep the topic they started from (their context); only the card moves. To rename a topic instead, write its overview with a new "# title" line (topic_write).',
    { task: { type: 'string', description: 'The task id (or its start) from overview.' }, topic: { type: 'string', description: 'A topic id or name from overview, or a new name for a new topic.' } }, ['task', 'topic'],
    async (orchId, args) => {
      const task = pick((await store.ledger(orchId)).tasks, args.task, 'task'), topic = await topics.resolve(orchId, { topic: args.topic });
      await store.mutate(orchId, draft => { const item = draft.tasks.find(found => found.id === task.id); if (item) { item.topicId = topic.id; item.updatedAt = now(); } });
      await store.journal(orchId, { kind: 'task_topic', task: task.id, topic: topic.id, ...(task.topicId && { from: task.topicId }), ...(topic.created && { created: true }) }).catch(() => {});
      host.changed();
      return { task: task.id, topic: topic.id, title: topic.title, ...(topic.created && { created: true, definition: NEW_TOPIC }) };
    });
  tool('runner_close', 'End a runner you no longer need with archive: true (its session ends and it leaves the board; its conversation stays and runner_send still continues it), or park it without archive: its session ends but it stays on the board, pinned (runner_set keep), for work that will come back to it. Not while it works: wait for its turn to end or stop it first (runner_stop). A runner whose work is done ends by itself, so close one only to end it sooner.', { runner: runnerArg, archive: { type: 'boolean' } }, ['runner'], (orchId, args) => api.close(orchId, args));
  tool('runner_set', `Change what a runner works with: its model or effort (from its next turn on), its account (account: an id from usage, so only an account the user allowed for runners; the conversation continues on it from the runner's next message, also for a handed-over chat; refused while the runner works, so wait for its turn to end or stop it; use it when a runner reports login_required, its account is used up, or the work should be spread over the accounts), its auto compact window (compact_window: tokens, ${LIMITS.compactMin} to ${LIMITS.compactMax}, capped at the model's own window; 0 turns auto compact off; claude and codex only, codex cannot turn it off), and whether it is compacted while idle before its cache goes cold (idle_compact, claude only). Raise the window or turn compacting off before one large task that must not lose its working state half-way. budget_usd: its budget from now on, in dollars (more or less than it has): how a runner that spent its budget is given more.`,
    { runner: runnerArg, model: { type: 'string' }, effort: { type: 'string', enum: EFFORTS }, compact_window: { type: 'integer' }, idle_compact: { type: 'boolean' }, reason: { type: 'string', description: 'Why it needs opus, effort xhigh or max, or more than the user\'s runner default (one line). Required for those.' }, budget_usd: { type: 'number', description: 'Dollars this runner may cost from now on, subagents included.' }, account: { type: 'string', description: 'Move the runner to this account (an id from usage).' },
      keep: { type: 'boolean', description: 'true pins the runner: once its work is done it rests on the board instead of ending, for work you will give it again (it still ends after keep_days unused). false lets it end when nothing waits for it. Pin only a runner you mean to come back to: every pinned one stays on the user\x27s board.' } }, ['runner'], (orchId, args) => api.set(orchId, args));
  tool('runner_compact', 'Have a runner summarize its conversation now, between tasks: its context shrinks and its next turns cost less, at the price of detail it no longer has. Use it when the runner goes on with related work and its context is large (overview shows contextTokens and the last compaction); retire it instead (runner_close) when the next work is unrelated. Not while it works.', { runner: runnerArg }, ['runner'], (orchId, args) => api.compact(orchId, args));
  tool('runner_limits', `Read or change your own runner limits: how many may be live at once (max_active, 1 to ${LIMITS.maxActive}) and after how many days a parked runner is retired (keep_days, 1 to ${LIMITS.keepDays}; its conversation stays readable). Change them only when the user told you to: these are the user's limits, not yours to raise for convenience. Without arguments it only reads.`,
    { max_active: { type: 'integer' }, keep_days: { type: 'integer' } }, [], (orchId, args) => api.limits(orchId, args));
  return api;
}
