// Work an orchestrator put off (docs/ORCHESTRATOR.md, "예약"): a runner to start or a message to send later, at a time or when an account's
// plan window resets. The queue is ADE's (`<dataRoot>/orchestration/queue.json`), not the orchestrator's conversation, so a job runs whether or
// not that chat is awake, and a job whose time passed while ADE was closed runs as soon as ADE is open again.
//   A job is { id, orchId, dueAt, cond?: { agent, account, window }, action: { tool: 'runner_start' | 'runner_send', args }, note, status:
//   'waiting' | 'done' | 'failed' | 'cancelled', createdAt, tries, ranAt?, error?, result? }. `cond`: the job waits for that window to reset;
//   it is read again when the job is due, and a window that is still used up moves the job to its new reset time.
//   `slot: true`: a runner_start that found every runner place taken (runners.js start). It runs as soon as a place comes free (slotFreed), keeps
//   waiting while none is (up to maxDays), and its orchestrator is told only when it cannot run.
//   `task_recheck` (args { task }) is ADE's own job, made by blocked.js for a task that waits on someone else or on a time: when it is due the orchestrator is
//   asked to look again, and the wait goes on or ends there. It is not one of the orchestrator's `waiting` jobs (queue_add cannot make it, and it does not
//   count against their number), and when it cannot run (a spending rule, six tries) the task goes to the user (host.rechecked).
//   When a job ran, its orchestrator is told (a started runner also reports its own turn, as always). The user sees the waiting jobs on the
//   board and may cancel one or run it now.
//   host: what the local server lends this module
//     run(orchId, tool, args)           -> does what the tool would do now (runners.js start / send)
//     check(orchId, tool, args)         refuses what could never run (a project that is not the orchestrator's, an unknown runner)
//     usage(agent, account, { force })  -> the provider's reading for an account (usage.js status)
//     defaultAccount(agent)             -> the account new chats of an agent start on
//     note(orchId, key, line)           a line for the orchestrator's next notice (wake.js)
//     fold(orchId, fromTask, intoTask)  the board's task of a merged job goes into the other's (ledger.js fold)
//     rechecked(orchId, taskId, error)  a recheck could not run: the task's wait goes to the user (blocked.js)
//     changed(events?)                  tells the windows
//     paused?()                         true while Orchestrator V1 is off: a tick runs nothing
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, serial } from '../files.js';
import { WINDOWS } from '../chat-limit.js';
import { defineTool } from './tools.js';

export const QUEUE = { waiting: 20, kept: 40, shownMs: 86_400_000, maxDays: 30, slackMs: 60_000, checkMs: 60_000, retryMs: 10 * 60_000, tries: 6, staleMs: 2 * 60_000, staleMaxMs: 6 * 3_600_000 };
const TOOLS = ['runner_start', 'runner_send'], OWN = ['task_recheck'], AGENTS = ['claude', 'codex', 'grok'];
const LATER = ['RUNNER_LIMIT', 'CHAT_BUSY', 'SPEND_LIMIT'];
const NOT_NOW = { RUNNER_LIMIT: '러너가 상한만큼 열려 있어 지금 실행할 수 없습니다. 예약은 그대로 둡니다.', CHAT_BUSY: '러너가 작업 중이라 지금 보낼 수 없습니다. 예약은 그대로 둡니다.', SPEND_LIMIT: '사용 제한에 걸려 있어 지금 실행할 수 없습니다. 예약은 그대로 둡니다.', CREDIT_NOT_ALLOWED: '크레딧을 허용하지 않은 계정이라 지금 실행할 수 없습니다. 예약은 그대로 둡니다.' };
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const iso = at => new Date(at).toISOString();
const counted = item => !OWN.includes(item.action.tool);
const valid = item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.orchId === 'string' && Number.isFinite(item.dueAt) && [...TOOLS, ...OWN].includes(item.action?.tool) && item.action.args && typeof item.action.args === 'object' && ['waiting', 'done', 'failed', 'cancelled'].includes(item.status);

export function createQueue({ root, store, host, now = Date.now, newId = randomUUID, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const file = path.join(root, 'queue.json'), write = serial();
  let cache = null, timer = null, ticking = Promise.resolve();
  // A file that is missing, broken or something else is an empty queue.
  const all = async () => cache ??= await fs.readFile(file, 'utf8').then(text => { const list = JSON.parse(text); return Array.isArray(list) ? list.filter(valid) : []; }).catch(() => []);
  const save = async list => {
    cache = list;
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(list), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  // `change(list)` returns the next list (or nothing to keep it) and its answer as [next, answer].
  const edit = change => write(async () => { const [next, answer] = await change(await all()); if (next) await save(next); return answer; });
  const patch = (id, change) => edit(list => { const found = list.find(item => item.id === id); return found ? [list.map(item => item === found ? { ...found, ...change } : item), { ...found, ...change }] : [null, null]; });
  // One check while anything waits, at the next due time or after a minute at most: a computer that slept does not keep a timer's promise.
  async function arm() {
    if (timer) { clearTimer(timer); timer = null; }
    const waiting = (await all()).filter(item => item.status === 'waiting');
    if (!waiting.length) return;
    const next = Math.min(...waiting.map(item => item.dueAt));
    timer = setTimer(() => { timer = null; void api.tick().catch(() => {}); }, Math.min(Math.max(next - now(), 0), QUEUE.checkMs));
    timer.unref?.();
  }
  const about = item => item.action.tool === 'task_recheck' ? 'look again at a task that waits' : item.action.tool === 'runner_start' ? `start a runner in ${path.basename(String(item.action.args.project ?? ''))}` : `send runner ${String(item.action.args.runner ?? '').slice(0, 8)} a message`;
  // The window a job waits for, as the provider reports it now.
  async function windowOf(cond, force) {
    const reading = await Promise.resolve(host.usage(cond.agent, cond.account, { force })).catch(() => null);
    return reading?.windows?.find(item => item.key === cond.window) ?? null;
  }
  async function run(item, { byUser = false } = {}) {
    // The window it waits for is read now: still used up means it has not reset (a manual run does not ask).
    if (item.cond && !byUser) {
      const window = await windowOf(item.cond, true);
      // Full, with its own reset time already past: the reading is from before the reset (a 429 serves the last good one, usage.js), not a
      // window used up again. Seen: a job read such a reading six times in 50 minutes after its reset and failed "still used up". It reads
      // again in a few minutes without spending a try, for a few hours at most; after that a stuck reading counts as one again.
      const stale = window && window.percent >= 100 && window.resetsAt > 0 && window.resetsAt <= now() && now() - window.resetsAt < QUEUE.staleMaxMs;
      if (stale) { await patch(item.id, { dueAt: now() + QUEUE.staleMs }); host.changed(); return; }
      if (window && window.percent >= 100) {
        if (item.tries + 1 >= QUEUE.tries) { await finish(item, 'failed', `the ${item.cond.window} window of ${item.cond.agent}:${item.cond.account} is still used up`); return; }
        await patch(item.id, { tries: item.tries + 1, dueAt: window.resetsAt && window.resetsAt > now() ? window.resetsAt + QUEUE.slackMs : now() + QUEUE.retryMs });
        host.changed();
        return;
      }
    }
    try {
      const result = await host.run(item.orchId, item.action.tool, item.action.args, { queued: true, ...(item.said && { said: item.said }) });
      await finish(item, 'done', '', result);
    } catch (error) {
      // What stands in the way only for now (every runner slot taken, a busy runner, a spending rule): the user is told why and the job keeps
      // waiting; on its own time it is tried again a few times before it fails.
      if (byUser && Object.hasOwn(NOT_NOW, error?.code)) throw fault(error.code, NOT_NOW[error.code], 409);
      // Waiting for a place is what a slot job is for: it waits on (slotFreed brings it forward) without using up its tries.
      if (!byUser && item.slot && error?.code === 'RUNNER_LIMIT' && now() - item.createdAt < QUEUE.maxDays * 86_400_000) { await patch(item.id, { dueAt: now() + QUEUE.retryMs }); host.changed(); return; }
      if (!byUser && LATER.includes(error?.code) && item.tries + 1 < QUEUE.tries) { await patch(item.id, { tries: item.tries + 1, dueAt: now() + QUEUE.retryMs }); host.changed(); return; }
      await finish(item, 'failed', error?.message ?? String(error));
    }
  }
  async function finish(item, status, error, result) {
    const entry = await store.get(item.orchId).catch(() => null);
    await edit(list => {
      const next = list.map(other => other.id === item.id ? { ...other, status, ranAt: now(), ...(error && { error: clip(error, 400) }), ...(result?.runner && { result: { runner: result.runner } }) } : other);
      // What is over is kept for a while (the board shows what ran); the oldest go first.
      const over = next.filter(other => other.status !== 'waiting').sort((a, b) => (a.ranAt ?? 0) - (b.ranAt ?? 0)), dropped = new Set(over.slice(0, Math.max(0, over.length - QUEUE.kept)).map(other => other.id));
      return [next.filter(other => !dropped.has(other.id)), null];
    });
    if (!entry || entry.archivedAt) return;
    await store.journal(item.orchId, { kind: 'queue', job: item.id, status, note: clip(item.note, 200), ...(error && { error: clip(error, 200) }) }).catch(() => {});
    // A recheck tells the orchestrator itself (blocked.js); one that could not run puts its task before the user.
    if (item.action.tool === 'task_recheck') { if (status === 'failed') await Promise.resolve(host.rechecked?.(item.orchId, item.action.args.task, error)).catch(() => {}); host.changed(); return; }
    // A start that only waited for a place is no news when it runs: the runner tells its turn's end like any other.
    if (item.slot && status === 'done') { host.changed(); return; }
    host.note(item.orchId, `queue\0${item.id}`, status === 'done'
      ? `the queued job "${clip(item.note, 120)}" ran now: ${item.action.tool === 'runner_start' ? `runner ${String(result?.runner ?? '').slice(0, 8)} was started` : 'the message was sent'}. Bring the task of the board up to date.`
      : `the queued job "${clip(item.note, 120)}" (${about(item)}) could not run: ${clip(error, 300)} Decide what to do with that work: queue it again, do it another way, or tell the user.`);
    host.changed(status === 'failed' ? [{ kind: 'failed', orchId: item.orchId, title: entry.title, reason: 'queue', detail: clip(item.note, 160) }] : []);
  }
  const mine = async (orchId, token) => {
    if (typeof token !== 'string' || !token.trim()) throw fault('INVALID_INPUT', '"job" must be a job id from queue_list.');
    const list = (await all()).filter(item => item.orchId === orchId), wanted = token.trim(), exact = list.filter(item => item.id === wanted), near = exact.length ? exact : wanted.length >= 4 ? list.filter(item => item.id.startsWith(wanted)) : [];
    if (near.length !== 1) throw fault(near.length ? 'AMBIGUOUS' : 'NOT_FOUND', near.length ? 'More than one job matches. Use the full id from queue_list.' : 'No job of yours matches. queue_list shows them.', near.length ? 409 : 404);
    return near[0];
  };
  const shown = item => ({ id: item.id, status: item.status, due: iso(item.dueAt), does: about(item), note: item.note, ...(item.cond && { waitsFor: `${item.cond.agent}:${item.cond.account} ${item.cond.window} reset` }), ...(item.error && { error: item.error }), ...(item.result && { result: item.result }) });

  const api = {
    // queue_add. Exactly one of `at`, `in_minutes`, `when_reset` says when.
    async add(orchId, args) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      if (!TOOLS.includes(args.action)) throw fault('INVALID_INPUT', `"action" must be one of ${TOOLS.join(', ')}.`);
      if (!args.args || typeof args.args !== 'object' || Array.isArray(args.args)) throw fault('INVALID_INPUT', '"args" must be the arguments that action takes (as you would call it now).');
      if (typeof args.note !== 'string' || !args.note.trim() || args.note.length > 200) throw fault('INVALID_INPUT', '"note" must say in a line what this job is (1 to 200 characters): the user sees it.');
      if ([args.at, args.in_minutes, args.when_reset].filter(value => value !== undefined).length !== 1) throw fault('INVALID_INPUT', 'Say when with exactly one of "at" (a time), "in_minutes", or "when_reset" (an account\'s window).');
      let dueAt, cond;
      if (args.at !== undefined) { dueAt = typeof args.at === 'string' ? Date.parse(args.at) : NaN; if (!Number.isFinite(dueAt)) throw fault('INVALID_INPUT', '"at" must be a time like 2026-01-31T09:00:00+09:00.'); }
      else if (args.in_minutes !== undefined) { if (!Number.isFinite(args.in_minutes) || args.in_minutes < 1) throw fault('INVALID_INPUT', '"in_minutes" must be a number of minutes, 1 or more.'); dueAt = now() + Math.round(args.in_minutes) * 60_000; }
      else {
        const wanted = args.when_reset ?? {}, agent = wanted.agent, window = wanted.window ?? 'session';
        if (!AGENTS.includes(agent) || !Object.hasOwn(WINDOWS, window)) throw fault('INVALID_INPUT', `"when_reset" needs "agent" (${AGENTS.join(', ')}) and "window" (${Object.keys(WINDOWS).join(', ')}; default session), and may name an "account".`);
        cond = { agent, account: typeof wanted.account === 'string' && wanted.account ? wanted.account : host.defaultAccount(agent), window };
        const reading = await windowOf(cond, true);
        if (!reading?.resetsAt) throw fault('NO_RESET_TIME', `No reset time is known for the ${window} window of ${agent}:${cond.account} (usage shows what is known). Give a time with "at" or "in_minutes" instead.`, 409);
        dueAt = Math.max(reading.resetsAt, now()) + QUEUE.slackMs;
      }
      if (dueAt > now() + QUEUE.maxDays * 86_400_000) throw fault('INVALID_INPUT', `A job can wait ${QUEUE.maxDays} days at most.`);
      await host.check(orchId, args.action, args.args);
      // The user's words of this turn go with the job: it runs when another turn, or none, is under way (words.js).
      const said = await host.said?.(orchId);
      const made = { id: newId(), orchId, dueAt: Math.max(dueAt, now()), ...(cond && { cond }), ...(said?.length && { said }), action: { tool: args.action, args: structuredClone(args.args) }, note: clip(args.note, 200), status: 'waiting', createdAt: now(), tries: 0 };
      await edit(list => {
        if (list.filter(item => item.orchId === orchId && item.status === 'waiting' && counted(item)).length >= QUEUE.waiting) throw fault('QUEUE_LIMIT', `${QUEUE.waiting} of your jobs already wait. Cancel the ones that are no longer needed (queue_cancel).`, 409);
        return [[...list, made], null];
      });
      await store.journal(orchId, { kind: 'queue', job: made.id, status: 'waiting', note: made.note, due: iso(made.dueAt) });
      await arm(); host.changed();
      return { job: made.id, due: iso(made.dueAt), ...(cond && { waitsFor: `${cond.agent}:${cond.account} ${cond.window} reset` }), note: 'ADE runs it then, also when this chat is asleep, and tells you. Put the task on "waiting" and tell the user in one line what waits and until when.' };
    },
    // blocked.js: the recheck of a task that waits on a time or on someone else. One waits per task; a new one replaces it, the same one (same time) stays.
    async addRecheck(orchId, { task, dueAt, note }) {
      const made = { id: newId(), orchId, dueAt: Math.max(dueAt, now()), action: { tool: 'task_recheck', args: { task } }, note: clip(note, 200), status: 'waiting', createdAt: now(), tries: 0 };
      const added = await edit(list => {
        const mine = list.filter(item => item.orchId === orchId && item.status === 'waiting' && item.action.tool === 'task_recheck' && item.action.args.task === task);
        if (mine.length === 1 && mine[0].dueAt === made.dueAt) return [null, false];
        return [[...list.map(item => mine.includes(item) ? { ...item, status: 'cancelled', ranAt: now() } : item), made], true];
      });
      if (!added) return;
      await store.journal(orchId, { kind: 'queue', job: made.id, status: 'waiting', note: made.note, due: iso(made.dueAt) }).catch(() => {});
      await arm(); host.changed();
    },
    // The wait of the task ended: its recheck is no longer needed (nobody is told).
    async cancelRecheck(orchId, task) {
      const gone = await edit(list => {
        const mine = list.filter(item => item.orchId === orchId && item.status === 'waiting' && item.action.tool === 'task_recheck' && item.action.args.task === task);
        return mine.length ? [list.map(item => mine.includes(item) ? { ...item, status: 'cancelled', ranAt: now() } : item), true] : [null, false];
      });
      if (gone) { await arm(); host.changed(); }
    },
    async list(orchId) { const list = (await all()).filter(item => item.orchId === orchId); return { waiting: list.filter(item => item.status === 'waiting').sort((a, b) => a.dueAt - b.dueAt).map(shown), recent: list.filter(item => item.status !== 'waiting').sort((a, b) => (b.ranAt ?? 0) - (a.ranAt ?? 0)).slice(0, 5).map(shown) }; },
    // The jobs as they are kept, rechecks aside: what Orchestrator V2 takes over (desk/from-v1.js).
    async waiting(orchId) { return (await all()).filter(item => item.orchId === orchId && item.status === 'waiting' && item.action.tool !== 'task_recheck'); },
    async cancel(orchId, token) {
      const item = await mine(orchId, token);
      if (item.status !== 'waiting') throw fault('NOT_FOUND', 'That job is no longer waiting.', 404);
      await patch(item.id, { status: 'cancelled', ranAt: now() });
      await store.journal(orchId, { kind: 'queue', job: item.id, status: 'cancelled', note: item.note }).catch(() => {});
      await arm(); host.changed();
      return { job: item.id, status: 'cancelled' };
    },
    // queue_merge: one waiting runner_start goes into another (same project): the runner that gets it carries every requirement of both, the folded job
    // is cancelled and its board task is folded into the other's, so nothing is lost and nothing is on the board twice.
    async merge(orchId, args) {
      const from = await mine(orchId, args.job), into = await mine(orchId, args.into_job);
      if (from.id === into.id) throw fault('INVALID_INPUT', '"job" and "into_job" must be two different jobs.');
      for (const item of [from, into]) {
        if (item.status !== 'waiting') throw fault('NOT_FOUND', 'A job that is no longer waiting cannot be merged.', 404);
        if (item.action.tool !== 'runner_start') throw fault('INVALID_INPUT', 'Only waiting runner_start jobs can be merged. For a runner_send job, cancel it and send the text to the runner you chose.');
      }
      if (from.action.args.project !== into.action.args.project) throw fault('INVALID_INPUT', 'Both jobs must start in the same project. Work in different projects is not merged.');
      const a = String(into.action.args.task ?? ''), b = String(from.action.args.task ?? ''), label = clip(from.note, 120);
      const task = `${a}\n\n--- Also, merged from the job "${label}": every requirement below counts as much as the ones above ---\n${b}`;
      if (task.length > 20_000) throw fault('INVALID_INPUT', 'The merged task would be longer than 20000 characters. Merge less, or keep them apart.');
      const keep = into.action.args.task_id ?? null, drop = from.action.args.task_id ?? null, taskId = keep ?? drop;
      const note = clip(`${into.note} + ${from.note}`, 200);
      const said = [...into.said ?? [], ...from.said ?? []];
      await edit(list => [list.map(item => item.id === into.id ? { ...item, note, ...(said.length && { said }), dueAt: Math.min(item.dueAt, from.dueAt), action: { tool: 'runner_start', args: { ...item.action.args, task, ...(taskId && { task_id: taskId }) } } }
        : item.id === from.id ? { ...item, status: 'cancelled', ranAt: now() } : item), null]);
      if (keep && drop && keep !== drop) await Promise.resolve(host.fold?.(orchId, drop, keep)).catch(() => {});
      await store.journal(orchId, { kind: 'queue', job: from.id, status: 'merged', note: clip(`${label} -> ${into.id.slice(0, 8)}`, 200) }).catch(() => {});
      await arm(); host.changed();
      return { job: into.id, merged: from.id, note: 'The folded job is cancelled and its task is on the one that goes on. Tell the user in one line what was merged.' };
    },
    // The user in the window: cancel a job (its orchestrator is told), or run it now without waiting for its window.
    async cancelByUser(orchId, id) {
      const done = await api.cancel(orchId, id), item = (await all()).find(other => other.id === done.job);
      host.note(orchId, `queue\0${done.job}`, `the user cancelled the queued job "${clip(item?.note, 120)}". Do not queue it again unless they ask; bring its task up to date.`);
      return {};
    },
    async runByUser(orchId, id) {
      const item = await mine(orchId, id);
      // A failed one can be run again by hand (feedback #69); a failed recheck went to the user as a card instead.
      if (item.status !== 'waiting' && !(item.status === 'failed' && item.action.tool !== 'task_recheck')) throw fault('NOT_FOUND', '이미 실행했거나 취소한 예약입니다.', 404);
      await run(item, { byUser: true });
      await arm();
      return {};
    },
    // What the board draws: what waits, and what failed in the last day.
    async board(orchId) {
      const list = (await all()).filter(item => item.orchId === orchId), line = item => ({ id: item.id, status: item.status, dueAt: item.dueAt, tool: item.action.tool, target: item.action.tool === 'task_recheck' ? String(item.action.args.task ?? '') : item.action.tool === 'runner_start' ? String(item.action.args.project ?? '') : String(item.action.args.runner ?? ''), note: item.note, ...(item.cond && { cond: item.cond }), ...(item.slot && { slot: true }), ...((item.action.tool === 'task_recheck' ? item.action.args.task : item.action.args.task_id) && { taskId: item.action.tool === 'task_recheck' ? item.action.args.task : item.action.args.task_id }), ...(item.ranAt && { ranAt: item.ranAt }), ...(item.error && { error: item.error }) });
      return [...list.filter(item => item.status === 'waiting').sort((a, b) => a.dueAt - b.dueAt), ...list.filter(item => item.status === 'failed' && now() - (item.ranAt ?? 0) < QUEUE.shownMs).sort((a, b) => (b.ranAt ?? 0) - (a.ranAt ?? 0)).slice(0, 3)].map(line);
    },
    // runner_start found every place taken (runners.js start): the start waits here and runs when one comes free.
    async waitForSlot(orchId, { tool, args, note, said }) {
      const made = { id: newId(), orchId, dueAt: now() + QUEUE.retryMs, ...(said?.length && { said }), action: { tool, args: structuredClone(args) }, note: clip(note, 200) || 'runner', status: 'waiting', createdAt: now(), tries: 0, slot: true };
      const position = await edit(list => {
        const waiting = list.filter(item => item.orchId === orchId && item.status === 'waiting' && counted(item));
        if (waiting.length >= QUEUE.waiting) throw fault('QUEUE_LIMIT', `${QUEUE.waiting} of your jobs already wait. Cancel the ones that are no longer needed (queue_cancel).`, 409);
        return [[...list, made], waiting.filter(item => item.slot).length + 1];
      });
      await store.journal(orchId, { kind: 'queue', job: made.id, status: 'waiting', note: made.note, slot: true });
      await arm();
      // Other starts that wait in the same project: candidates to merge with (queue_merge) instead of a second runner for the same code.
      const similar = (await all()).filter(item => item.orchId === orchId && item.status === 'waiting' && item.id !== made.id && item.action.tool === 'runner_start' && item.action.args.project === args.project).map(item => ({ job: item.id, note: item.note }));
      return { job: made.id, position, ...(similar.length && { similar }) };
    },
    // A place came free (a runner parked, retired, or done): the starts that wait for one run now, oldest first.
    async slotFreed(orchId) {
      const ids = new Set((await all()).filter(item => item.orchId === orchId && item.slot && item.status === 'waiting').map(item => item.id));
      if (!ids.size) return;
      await edit(list => [list.map(item => ids.has(item.id) ? { ...item, dueAt: Math.min(item.dueAt, now()) } : item), null]);
      await api.tick();
    },
    dropOrch: async orchId => { await edit(list => [list.filter(item => item.orchId !== orchId), null]); await arm(); },
    // Everything that is due runs, one after another (a job may start a runner the next one counts against). One round at a time: the timer and a
    // freed place may ask at once, and a job must not run twice.
    tick() {
      const round = ticking.then(async () => {
        // Orchestrator V1 off (host.paused): nothing runs and the timer is not set again; the server ticks once more when it is turned on.
        if (host.paused?.()) return;
        const due = (await all()).filter(item => item.status === 'waiting' && item.dueAt <= now()).sort((a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt);
        for (const item of due) {
          const fresh = (await all()).find(other => other.id === item.id);
          if (fresh?.status !== 'waiting' || fresh.dueAt > now()) continue;
          const entry = await store.get(item.orchId).catch(() => null);
          if (!entry || entry.archivedAt) { await patch(item.id, { status: 'cancelled', ranAt: now() }); continue; }
          await run(fresh);
        }
        await arm();
      });
      ticking = round.catch(() => {});
      return round;
    },
    // After a start of the server: what came due while ADE was closed runs now.
    recover: () => api.tick()
  };

  const tool = (name, description, properties, required, call, annotations) => defineTool({ name, roles: ['orchestrator'], description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, ...(annotations && { annotations }), run: (caller, args) => call(caller.orch, args) });
  tool('queue_add', `Put work off: ADE starts a runner (action runner_start) or sends a runner a message (action runner_send) later, with "args" exactly as you would give that tool now. Say when with one of: at (a time with its zone), in_minutes, or when_reset { agent, account?, window: ${Object.keys(WINDOWS).join(' | ')} } for the moment an account's plan window resets (read again then; a window that is still used up moves the job on). Use it when an account is used up and no other fits, or when the user asked for a time. It runs even if ADE was closed at that time (then as soon as it is open). note: one line the user sees. Up to ${QUEUE.waiting} jobs wait at once.`,
    { action: { type: 'string', enum: TOOLS }, args: { type: 'object' }, at: { type: 'string' }, in_minutes: { type: 'number' }, when_reset: { type: 'object', properties: { agent: { type: 'string', enum: AGENTS }, account: { type: 'string' }, window: { type: 'string', enum: Object.keys(WINDOWS) } }, required: ['agent'], additionalProperties: false }, note: { type: 'string' } },
    ['action', 'args', 'note'], (orchId, args) => api.add(orchId, args));
  tool('queue_list', 'Your queued jobs: what waits (with when it is due and what it waits for) and the last ones that ran, failed or were cancelled.', {}, [], orchId => api.list(orchId), { readOnlyHint: true });
  tool('queue_cancel', 'Cancel a queued job that still waits. job: its id from queue_list (or its first 4+ characters).', { job: { type: 'string' } }, ['job'], (orchId, args) => api.cancel(orchId, args.job));
  tool('queue_merge', 'Merge two waiting runner_start jobs of the same project into one, so one runner does both and no place is used twice. job is folded into into_job (ids from queue_list, or the "similar" candidates a queued runner_start returned): the task text of both is kept whole, the folded job is cancelled and its board task is folded into the other. Use it when the jobs touch the same files or topic; never for unrelated work.', { job: { type: 'string' }, into_job: { type: 'string' } }, ['job', 'into_job'], (orchId, args) => api.merge(orchId, args));
  return api;
}
