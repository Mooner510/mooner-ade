// The board's contents (docs/ORCHESTRATOR.md): the tasks an orchestrator keeps for the user's requests, each with its steps as a to-do list and the
// runners that work on it; what a runner reports when it is done; the decisions worth remembering. All of it lives in the orchestrator's ledger and
// journal (store.js), not in a conversation, so a compacted or restarted orchestrator reads it back with `overview`.
//   host: what the local server lends this module
//     runners(orchId)     -> the orchestrator's runners as the board shows them (runners.js brief)
//     places(orchId, runners)   -> { projects, claims }: the projects it works in and who holds what there (access.js, notes.js, claims.js)
//     changed(events?)    tells the windows; `events` are what a window may notify about
//     released(orchId, runnerId)   a runner is done with its task: what it claimed is free again (claims.js)
//     markOf(caller, since)  -> { root, branch, from, to }: the commits a runner made, read from its folder when it reports (changes.js taskMark)
//     mail(caller)           -> { amendments, note } | null: what its orchestrator sent while it worked, read at its next task_step (runners.js mailbox)
//     closeout(caller, input, { summary }) -> what a finished session adds to its topic (topics.js), or null for a runner without one
//     blocked(orchId, taskId, before, extra)   a task's reason for waiting changed (blocked.js sync): its card for the user and its recheck follow it
import { unreadOf } from './seen.js';
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';
import { defineTool } from './tools.js';
import { RICH, cardGap, line, optionalLine, links as richLinks, facts as richFacts, evidence as richEvidence, doSteps, thenList, note as richNote, outcome as richOutcome, doneLine, resultGap } from './rich.js';
import { options as cardOptions } from './inbox.js';
import { cleanCloseout } from './topics.js';

export const TASKS = { open: 40, kept: 200, steps: 30, decisions: 8 };
export const TASK_STATUS = ['active', 'waiting', 'done', 'failed', 'cancelled'], STEP_STATE = ['todo', 'doing', 'done', 'skipped'], REPORT_STATUS = ['done', 'blocked', 'failed'];
const CLOSED = ['done', 'failed', 'cancelled'];
// Another runner still on the task: it is on it now and has not reported since it was given work (runners.js clears a runner's report when it is sent some).
// A runner that reported (done, blocked, failed) or was retired or put on another task is not.
export function othersOnIt(ledger, task, self) {
  return task.runnerIds.some(id => { if (id === self) return false; const item = ledger.runners.find(other => other.id === id); return Boolean(item) && item.taskId === task.id && item.state !== 'archived' && !item.report; });
}
// A finished task takes a follow-up of the same work on the same card (task_id), however long ago it closed (the user decided: no time limit): it is opened
// again, its result goes to the task's results (kept, never wiped), and the new steps go under the old ones. A cancelled task is not taken up again.
export const REUSABLE = ['done', 'failed'];
// The results a task keeps of its earlier rounds of work (the one it closed with last stays on the task itself), newest last.
export const RESULTS_KEPT = 20;
// A task's result as it closed, moved to its results when the task is opened again for more work: what the user reads on its card does not vanish.
export function archiveResult(ledger, task) {
  if (!task.summary && !task.check && !task.unverified) return;
  const report = (ledger.reports ?? []).filter(item => item.taskId === task.id).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  const asked = task.runnerIds.map(id => ledger.runners.find(runner => runner.id === id)?.task).find(Boolean);
  const kept = { at: task.closedAt ?? task.updatedAt, status: task.status, ...(task.summary && { summary: task.summary }), ...(task.outcome && { outcome: task.outcome }), ...(task.check && { check: task.check }), ...(task.unverified && { unverified: task.unverified }),
    ...(task.evidence && { evidence: task.evidence }), ...(task.links && { links: task.links }), upTo: task.steps.length, runnerIds: [...task.runnerIds], ...(report && { report: report.id }), ...(asked && { asked }) };
  task.results = [...(task.results ?? []), kept].slice(-RESULTS_KEPT);
  // Its check goes with it: the work goes on, and the result it closes with next brings its own (an open review left here would ask about an old result).
  for (const step of task.steps) if (step.kind === 'review' && step.state === 'todo') step.state = 'skipped';
  delete task.summary; delete task.outcome; delete task.check; delete task.unverified; delete task.evidence; delete task.links;
}
// Steps the orchestrator adds to a task for more of the same work (runner_send / runner_start task_id with steps): below the old ones, marked with when they came.
// `owner`: the runner the steps are given to (runner_send), so the board names who does each before it marks one.
export function addSteps(task, list, at, owner) {
  const added = steps(list).map(step => ({ ...step, at, ...(owner && { owner }) }));
  if (task.steps.length + added.length > TASKS.steps) throw fault('INVALID_INPUT', `A task holds up to ${TASKS.steps} steps; this one has ${task.steps.length}. Fold finished ones into fewer, or give the new work its own task.`);
  task.steps.push(...added);
  return added.length;
}
// Why a task waits (`blocked_on`, docs/ORCHESTRATOR.md "멈춘 이유"). user_decision and user_action are the user's turn (a card in 확인 필요); until_time and
// external are watched by ADE (a recheck in the queue, blocked.js); error is a stop nobody is waiting for.
export const BLOCKED = { kinds: ['user_decision', 'user_action', 'until_time', 'external', 'error'], rechecks: 6, defaultMinutes: 120, minMinutes: 5, maxEveryMs: 24 * 3_600_000, maxDays: 30 };
export const BLOCKED_USER = ['user_decision', 'user_action'], BLOCKED_TIMED = ['until_time', 'external'];
// An external wait whose `who` is the user (seen: a decision card refused for lacking evidence came back as external, who "사용자": the board then showed
// no card, nothing in progress and no result, while the reply told the user to choose).
const WAITS_FOR_USER = /^\s*(?:the\s+)?(?:user|me|myself|사용자|유저|본인)(?:님)?\s*$/i;
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const str = (value, name, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw fault('INVALID_INPUT', `"${name}" must be text of 1 to ${max} characters.`); return value.trim(); };
const one = (value, name, list) => { if (!list.includes(value)) throw fault('INVALID_INPUT', `"${name}" must be one of ${list.join(', ')}.`); return value; };

// A step: { text, state, by? (the runner that marked it last), owner? (who it is given to: a runner id, or 'user' for the user's review), note? (what the
// runner is on or found, one line, task_step "note"), kind? ('review': the user checks a result, made by ADE, see reviewStep), at? }.
export const STEP = { note: 160 };
const REVIEW = 'review';
// task_upsert sends the whole list again: a step it names again (same text) keeps who has it and what it says, and the user's open review steps, which
// the orchestrator does not write, stay (they end with the user's answer, never by being left out of a list).
function keepSteps(old, fresh) {
  const byText = new Map(old.filter(step => step.kind !== REVIEW).map(step => [step.text, step]));
  const kept = fresh.map(step => { const was = byText.get(step.text); return was ? { ...was, ...step } : step; });
  const reviews = old.filter(step => step.kind === REVIEW && step.state === 'todo');
  return [...kept, ...reviews].slice(-TASKS.steps);
}
// The user's check of a result, as a step of its task: what to look at (the result's check lines) is on the task, the step says it is the user's turn.
// It ends only with the user's answer (seen.js markSeen naming the task, or the answer on a card), never by opening the result. One is open at a time.
export function reviewStep(task, at, text) {
  for (const step of task.steps) if (step.kind === REVIEW && step.state === 'todo') step.state = 'skipped'; // an earlier result's check, replaced by this one
  task.steps.push({ text: flat(text, 300), state: 'todo', kind: REVIEW, owner: 'user', at });
  while (task.steps.length > TASKS.steps) { const drop = task.steps.findIndex(step => step.state === 'done' || step.state === 'skipped'); task.steps.splice(drop < 0 ? 0 : drop, 1); }
}
// The user answered (a card, or 확인함 on the result): the open review step is done. Returns whether one was open.
export function reviewed(task) {
  let changed = false;
  for (const step of task?.steps ?? []) if (step.kind === REVIEW && step.state === 'todo') { step.state = 'done'; changed = true; }
  return changed;
}
export const openReview = task => (task?.steps ?? []).some(step => step.kind === REVIEW && step.state === 'todo');
// What the board shows of the tasks: a step a runner marked doing is in progress only while that runner works (a turn under way, or an approval it waits on).
// One whose runner's turn is over shows as not started, so a task nobody works on never reads 진행 중 (seen: a runner's turn ended during a restart and its
// step stayed "doing" on the board for good). The ledger keeps what the runner marked: its orchestrator reads it, and the runner goes on from it.
const AT_WORK = ['working', 'attention'];
export function shownTasks(tasks, runners = []) {
  const working = new Set(runners.filter(runner => AT_WORK.includes(runner.status)).map(runner => runner.id));
  const stopped = step => step.state === 'doing' && Boolean(step.by ?? step.owner) && !working.has(step.by ?? step.owner);
  return tasks.map(task => !['active', 'waiting'].includes(task.status) || !task.steps?.some(stopped) ? task : { ...task, steps: task.steps.map(step => stopped(step) ? { ...step, state: 'todo', stopped: true } : step) });
}
// A task closes (done, failed, cancelled): no step of it is left to do or being done, whoever closes it. Left as they were, they stood on the board as work
// still waiting on a finished or cancelled task (seen: 3 of 124 tasks, each closed by the orchestrator's task_upsert, and a merged-away task).
// Done: a step being done is done with it; on failed or cancelled it is skipped. A step nobody started is skipped and marked `unmarked`, so the orchestrator
// is told which (runners.js unmarkedLine) and the screens can say it was left, not done. The user's open review is not work of the task: it stays.
// Returns the texts of the steps it skipped.
export function settleSteps(task, status = task.status) {
  const skipped = [];
  for (const step of task.steps) {
    delete step.unmarked;
    if (step.kind === REVIEW || (step.state !== 'todo' && step.state !== 'doing')) continue;
    if (step.state === 'doing' && status === 'done') { step.state = 'done'; continue; }
    step.state = 'skipped'; step.unmarked = true; skipped.push(step.text);
  }
  return skipped;
}
const skippedNote = texts => texts.length ? { skipped_steps: texts.map(text => flat(text, 80)), skipped_note: 'The task closed with these steps never finished, so the board shows them skipped (not done, not waiting). If that work is still to do, give it to a runner (runner_send task_id with steps).' } : {};
function steps(value) {
  if (!Array.isArray(value) || value.length > TASKS.steps) throw fault('INVALID_INPUT', `"steps" must be a list of up to ${TASKS.steps} steps.`);
  return value.map(item => {
    const step = typeof item === 'string' ? { text: item } : item && typeof item === 'object' ? item : {};
    return { text: flat(str(step.text, 'text', 300), 300), state: step.state === undefined ? 'todo' : one(step.state, 'state', STEP_STATE) };
  });
}
// An id, or the start of one (4+ characters) when only one matches: what an agent copies from overview.
export function pick(list, token, what) {
  const wanted = str(token, what, 128), exact = list.filter(item => item.id === wanted), near = exact.length ? exact : wanted.length >= 4 ? list.filter(item => item.id.startsWith(wanted)) : [];
  if (near.length === 1) return near[0];
  throw fault(near.length ? 'AMBIGUOUS' : 'NOT_FOUND', near.length ? `"${wanted}" matches more than one ${what}. Use the full id from overview.` : `No ${what} matches "${wanted}". overview lists them.`, near.length ? 409 : 404);
}
// blocked_on as a task keeps it: { kind, who?, what, since, recheckAt? (until_time, external), everyMs? and checks? (external: the gap between rechecks, and how many ran) }.
// The same wait said again (same kind) keeps its start and its count, so a recheck that finds nothing new does not start the wait over.
export function blockedOn(value, now, previous) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fault('INVALID_INPUT', `"blocked_on" must be { kind (${BLOCKED.kinds.join(', ')}), what, who?, recheck_at? }, or null to clear it.`);
  const kind = one(value.kind, 'blocked_on.kind', BLOCKED.kinds), user = BLOCKED_USER.includes(kind), what = user ? line(value.what, 'blocked_on.what', RICH.title, '"summary", "steps" and "note"') : flat(str(value.what, 'blocked_on.what', 300), 300), who = value.who === undefined ? '' : flat(str(value.who, 'blocked_on.who', 80), 80);
  if (kind === 'external' && WAITS_FOR_USER.test(who)) throw fault('INVALID_INPUT', 'external waits for someone other than the user, and shows the user no card. What the user has to decide or look at is user_decision (a card in 확인 필요: give it the summary and the evidence it needs, also when it was refused for lacking them); one thing they must do themselves is user_action.');
  let recheckAt;
  if (BLOCKED_TIMED.includes(kind)) {
    if (value.recheck_at !== undefined) {
      recheckAt = typeof value.recheck_at === 'string' ? Date.parse(value.recheck_at) : NaN;
      if (!Number.isFinite(recheckAt)) throw fault('INVALID_INPUT', '"blocked_on.recheck_at" must be a time like 2026-01-31T09:00:00+09:00.');
    } else if (kind === 'until_time') throw fault('INVALID_INPUT', 'until_time needs "recheck_at": the time you wait until.');
    else recheckAt = now + BLOCKED.defaultMinutes * 60_000;
    if (kind === 'until_time' && recheckAt <= now) throw fault('INVALID_INPUT', '"blocked_on.recheck_at" is already past: there is nothing to wait for.');
    recheckAt = Math.max(recheckAt, now + BLOCKED.minMinutes * 60_000);
    if (recheckAt > now + BLOCKED.maxDays * 86_400_000) throw fault('INVALID_INPUT', `A task can wait ${BLOCKED.maxDays} days at most.`);
  } else if (value.recheck_at !== undefined) throw fault('INVALID_INPUT', '"blocked_on.recheck_at" is only for until_time and external.');
  const summary = optionalLine(value.summary, 'blocked_on.summary', RICH.summary, '"note"'), steps = user ? doSteps(value.steps) : [], then = user ? thenList(value.then) : [], note = user ? richNote(value.note) : undefined, linked = user ? richLinks(value.links, 'blocked_on.links') : [];
  if (user && value.detail !== undefined && (typeof value.detail !== 'string' || value.detail.length > RICH.detail)) throw fault('INVALID_INPUT', `"blocked_on.detail" is the explanation shown on the card and may be up to ${RICH.detail} characters. Put the longer text in a report and link it ("links") or show its blocks ("evidence").`);
  const detail = user ? value.detail?.trim() : undefined, shownFacts = user ? richFacts(value.facts, 'blocked_on.facts') : [], proof = user ? richEvidence(value.evidence, 'blocked_on.evidence') : undefined;
  const same = previous?.kind === kind;
  return { kind, ...(user && summary && { summary }), ...(steps.length && { steps }), ...(then.length && { then }), ...(note && { note }), ...(linked.length && { links: linked }), ...(detail && { detail }), ...(shownFacts.length && { facts: shownFacts }), ...(proof && { evidence: proof }), ...(who && { who }), what, since: same ? previous.since : now, ...(recheckAt && { recheckAt }),
    ...(kind === 'external' && { everyMs: Math.min(Math.max(recheckAt - now, BLOCKED.minMinutes * 60_000), BLOCKED.maxEveryMs), checks: same ? previous.checks ?? 0 : 0 }) };
}
const blockedView = (blocked, shown = at => new Date(at).toISOString()) => blocked && { kind: blocked.kind, ...(blocked.who && { who: blocked.who }), what: blocked.what, since: shown(blocked.since), ...(blocked.recheckAt && { [blocked.kind === 'until_time' ? 'until' : 'next_check']: shown(blocked.recheckAt) }), ...(blocked.checks !== undefined && { checks: `${blocked.checks}/${BLOCKED.rechecks}` }) };
// A wait on the user is read as a card: it must hold what decides it (rich.js cardGap), whoever writes it. `reports`: how many reports the task has.
// `pictures`: the pictures those reports hold (reports.js pictures), which a decision about pictures must show.
export function waitGap(wait, reports, pictures) {
  if (!wait || typeof wait !== 'object' || !BLOCKED_USER.includes(wait.kind)) return '';
  const options = Array.isArray(wait.options) ? wait.options : [];
  const prose = [wait.summary, wait.detail, wait.note, ...(Array.isArray(wait.steps) ? wait.steps.map(step => step?.text) : []), ...options.map(item => item?.description)].filter(item => typeof item === 'string').join(' ');
  return cardGap({ decision: wait.kind === 'user_decision' || options.length > 0, summary: wait.summary, detail: wait.detail, facts: wait.facts, evidence: wait.evidence, prose, reports, pictures });
}
const progress = task => `${task.steps.filter(step => step.state === 'done' || step.state === 'skipped').length}/${task.steps.length}`;
// A runner works on one task at a time: putting it on `task` takes it off every other one. An open task that loses its last runner this way is left with
// nobody on it while the board shows it waiting with no reason (seen: 작업 한 층으로 되돌리기, whose runner was sent a new_task while it worked). Returns
// those tasks so the orchestrator is told in the same tool result (leftNote) instead of finding the task stale later (blocked.js sweep).
export function leave(ledger, task, runnerIds) {
  const left = [];
  for (const other of ledger.tasks) {
    if (other === task || !other.runnerIds.some(id => runnerIds.includes(id))) continue;
    other.runnerIds = other.runnerIds.filter(id => !runnerIds.includes(id));
    if (!other.runnerIds.length && !CLOSED.includes(other.status)) left.push({ id: other.id, title: other.title, status: other.status });
  }
  return left;
}
// The runner the orchestrator named to take a task once it is free (task_upsert next_runner). It only shows the plan: it puts nobody on the task, and
// it goes once that runner is on the task (link), the task closes, or the runner is retired (runners.js patch).
export function dropNext(ledger, runnerId) { for (const task of ledger.tasks) if (task.nextRunner === runnerId) delete task.nextRunner; }
export const leftNote = left => left.length ? { left_without_runner: left.map(item => ({ task: item.id, title: item.title, status: item.status })),
  left_note: `${left.map(item => `"${flat(item.title, 80)}"`).join(', ')} ${left.length > 1 ? 'are' : 'is'} still open with no runner now: the board shows it waiting with no reason. In this same turn close it (task_upsert status done or cancelled, with a summary saying where its work went), or put a runner on it.` } : {};

export function createLedger({ store, host, now = Date.now, newId = randomUUID }) {
  // A change of a task's reason to wait reaches the card and the recheck (blocked.js); a failure there never undoes what the ledger holds.
  const sync = (orchId, taskId, before, extra) => Promise.resolve(host.blocked?.(orchId, taskId, before, extra)).catch(() => {});
  // Tasks closed before closing settled their steps (settleSteps) kept them open in the ledger: seen 13 steps on 4 closed tasks, one closed after the fix was
  // merged but by an older app. Settled here as a close would have (a step being done is done on a done task, the rest skipped and marked unmarked); the
  // user's open review is left. Steps already settled keep their marks. Written only when something changes.
  async function settleClosed(orchId) {
    const open = task => CLOSED.includes(task.status) && task.steps.some(step => step.kind !== REVIEW && (step.state === 'todo' || step.state === 'doing'));
    if (!(await store.ledger(orchId)).tasks.some(open)) return 0;
    const count = await store.mutate(orchId, ledger => {
      let settled = 0;
      for (const task of ledger.tasks.filter(open)) for (const step of task.steps) {
        if (step.kind === REVIEW || (step.state !== 'todo' && step.state !== 'doing')) continue;
        if (step.state === 'doing' && task.status === 'done') step.state = 'done'; else { step.state = 'skipped'; step.unmarked = true; }
        settled++;
      }
      return settled;
    });
    if (count) host.changed?.();
    return count;
  }
  const api = {
    // task_upsert: a new task (no `task`), or a change to one. `steps` replaces the list; `runners` names who works on it.
    // `quiet` (ADE's own calls only, never a tool's input): no alert for a task that is made closed, as when the user hands over a finished chat.
    async upsert(orchId, args, { quiet = false, queued = false } = {}) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      const change = {
        ...(args.title !== undefined && { title: flat(str(args.title, 'title', 120), 120) }), ...(args.status !== undefined && { status: one(args.status, 'status', TASK_STATUS) }),
        ...(args.steps !== undefined && { steps: steps(args.steps) }), ...(args.links !== undefined && { links: richLinks(args.links) }), ...(args.summary !== undefined && { summary: typeof args.summary === 'string' && args.summary.length <= 1000 ? args.summary.trim() : str(args.summary, 'summary', 1000) }),
        // What to check in the result and what was not verified, as task_done gives them (rich.js outcome): the orchestrator's own close of a shared task.
        ...richOutcome(args)
      };
      if (args.runners !== undefined && (!Array.isArray(args.runners) || args.runners.length > 32)) throw fault('INVALID_INPUT', '"runners" must be a list of runner ids.');
      if (args.next_runner !== undefined && args.next_runner !== null && typeof args.next_runner !== 'string') throw fault('INVALID_INPUT', '"next_runner" must be a runner id, or null to clear it.');
      // `blocked_on`: why the task waits (an object), or null for "no longer". It puts the task on waiting; any other status you give ends the wait.
      const wait = args.blocked_on;
      if (wait !== undefined && wait !== null) { blockedOn(wait, now(), null); if (args.status !== undefined && args.status !== 'waiting') throw fault('INVALID_INPUT', '"blocked_on" goes with status waiting (or none).'); }
      if (wait) { const own = args.task === undefined ? undefined : pick((await store.ledger(orchId)).tasks, args.task, 'task'), gap = waitGap(wait, own?.reportIds?.length ?? 0, own?.reportIds?.length ? await host.pictures?.(orchId, own.id) : undefined); if (gap) throw fault('INVALID_INPUT', gap); }
      const choices = wait && BLOCKED_USER.includes(wait.kind) && wait.options !== undefined ? cardOptions(wait.options) : undefined;
      let before = '', was = null, left = [], skippedNow = [];
      const task = await store.mutate(orchId, ledger => {
        let found;
        if (args.task === undefined) {
          if (!change.title) throw fault('INVALID_INPUT', 'A new task needs a "title". To change a task, name it with "task".');
          if (ledger.tasks.filter(item => !CLOSED.includes(item.status)).length >= TASKS.open) throw fault('TASK_LIMIT', `${TASKS.open} tasks are open. Close the ones that are done (status: done, failed or cancelled) first.`, 409);
          found = { id: newId(), title: change.title, status: 'active', steps: [], runnerIds: [], reportIds: [], createdAt: now(), updatedAt: now() };
          ledger.tasks.push(found);
        } else { found = pick(ledger.tasks, args.task, 'task'); before = found.status; }
        was = found.blockedOn ? structuredClone(found.blockedOn) : null;
        const next = typeof args.next_runner === 'string' ? pick(ledger.runners, args.next_runner, 'runner') : null;
        if (next?.detached) throw fault('INVALID_INPUT', 'The user took that runner back: it takes no more work. Start a new one or name another.');
        // A resting or ended runner (its session closed) never ends another turn, so nothing would remind the orchestrator of the plan: it is given the
        // task now (an ended one is continued too, runners.js send).
        if (next && next.taskId !== found.id && (next.state === 'parked' || next.state === 'archived')) throw fault('INVALID_INPUT', 'That runner is resting: give it the task now with runner_send. next_runner is for a runner that is busy with another task.');
        if (next && next.taskId !== found.id) found.nextRunner = next.id; else if (next || args.next_runner === null) delete found.nextRunner;
        // A task never waits without saying why: the moment it is put on waiting (not for a place in the queue) the reason is asked for, not found hours later.
        if (change.status === 'waiting' && wait === undefined && !was && !queued && !found.nextRunner) throw fault('INVALID_INPUT', 'A task on waiting needs its reason: give "blocked_on" { kind, what } (the user, a time, someone else), or leave it active.');
        // What the user was asked does not vanish by another action: it ends when the user answers (the card), or with the task. The orchestrator may end it
        // itself only by saying what the user told it ("user_said"), which is kept in the journal.
        const ends = wait === null || (wait && wait.kind !== was?.kind) || (change.status && change.status !== 'waiting' && !CLOSED.includes(change.status));
        if (was && BLOCKED_USER.includes(was.kind) && ends && args.user_said === undefined) throw fault('CONFLICT', 'The user was asked (a card in 확인 필요) and has not answered: that wait ends with their answer, so do not clear or change it. If the user told you in chat that it is done or decided, repeat it in "user_said"; to give the task up, close it (cancelled).', 409);
        // Opened again by the orchestrator (a closed task given an open status): its result goes to its results first, as link does.
        if (before && CLOSED.includes(before) && change.status && !CLOSED.includes(change.status)) archiveResult(ledger, found);
        const closesNow = change.status && CLOSED.includes(change.status) && !CLOSED.includes(found.status);
        Object.assign(found, change, change.steps && { steps: keepSteps(found.steps, change.steps) }, { updatedAt: now() });
        // unverified [] clears it: a later check settled every point (feedback #70: the card kept the old ones because [] was dropped).
        if (Array.isArray(args.unverified) && !args.unverified.length) delete found.unverified;
        // Closed by the orchestrator: the steps left open go with it (settleSteps), and it is told which were skipped.
        if (closesNow) skippedNow = settleSteps(found);
        // The orchestrator closes it with what to check: the user's review is a step of the task until they answer (as a runner's task_done does).
        if (closesNow && found.status === 'done' && found.check?.length) reviewStep(found, now(), found.check[0]);
        delete found.neglectedAt; // the orchestrator looked at it
        if (wait) {
          if (CLOSED.includes(found.status)) throw fault('CLOSED', 'This task is closed. Reopen it with status waiting (and blocked_on) or active first.', 409);
          found.status = 'waiting'; found.blockedOn = blockedOn(wait, now(), found.blockedOn);
        } else if (wait === null || (change.status && change.status !== 'waiting')) delete found.blockedOn;
        if (CLOSED.includes(found.status)) delete found.blockedOn;
        // The orchestrator said what the task waits for (or that it waits for nothing, or closed it): a runner's wait held back for it (report) is settled.
        if (wait !== undefined || CLOSED.includes(found.status)) delete found.heldWait;
        if (!found.summary) delete found.summary;
        if (CLOSED.includes(found.status)) found.closedAt ??= now(); else delete found.closedAt;
        if (args.runners !== undefined) {
          const ids = [...new Set(args.runners.map(token => pick(ledger.runners, token, 'runner').id))];
          // A runner works on one task at a time: naming it here takes it off the task it was on.
          left = leave(ledger, found, ids);
          for (const runner of ledger.runners) { if (ids.includes(runner.id)) runner.taskId = found.id; else if (runner.taskId === found.id) delete runner.taskId; }
          found.runnerIds = ids;
          if (ids.includes(found.nextRunner)) delete found.nextRunner;
        }
        if (CLOSED.includes(found.status) && found.nextRunner) {
          if (next) throw fault('CLOSED', 'This task is closed: no runner takes it next. Reopen it (status active or waiting) first.', 409);
          delete found.nextRunner;
        }
        // Closed tasks are kept for the board's history; the oldest go first.
        const closed = ledger.tasks.filter(item => CLOSED.includes(item.status)).sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
        if (closed.length > TASKS.kept) { const drop = new Set(closed.slice(0, closed.length - TASKS.kept).map(item => item.id)); ledger.tasks = ledger.tasks.filter(item => !drop.has(item.id) || item.id === found.id); }
        return structuredClone(found);
      });
      const closing = task.status !== before && CLOSED.includes(task.status);
      if (closing || args.task === undefined) await store.journal(orchId, { kind: 'task', task: task.id, title: task.title, status: task.status, ...(task.summary && { summary: flat(task.summary, 300) }) });
      // Closed done by the orchestrator: what is in place goes to the topic's "## Done" when it says so (outcome), or when no runner did the work (a runner's
      // own task_done already gave its line; the same work is not listed twice).
      if (closing && task.status === 'done' && task.topicId && (task.outcome || !task.runnerIds.length) && !quiet) await Promise.resolve(host.topicOutcome?.(orchId, task.topicId, { title: task.title, line: doneLine({ outcome: task.outcome, summary: task.summary }) })).catch(() => {});
      if (task.blockedOn?.kind !== was?.kind || task.blockedOn?.what !== was?.what) await store.journal(orchId, { kind: 'task_blocked', task: task.id, ...(task.blockedOn ? { on: task.blockedOn.kind, what: flat(task.blockedOn.what, 200) } : { on: 'none' }) });
      if (args.user_said !== undefined && was && !task.blockedOn) await store.journal(orchId, { kind: 'task_blocked', task: task.id, on: 'none', ended: 'user_said', said: flat(args.user_said, 300) });
      await sync(orchId, task.id, was, { options: choices, quiet });
      host.changed(quiet ? [] : closing && task.status === 'done' ? [{ kind: 'done', orchId, title: entry.title, reason: 'done', detail: task.title, taskId: task.id }]
        : closing && task.status === 'failed' ? [{ kind: 'failed', orchId, title: entry.title, reason: 'task', detail: task.summary ? `${task.title}: ${flat(task.summary, 120)}` : task.title }] : []);
      // A change that leaves an existing task open with nothing moving it (no runner at work, nothing queued, planned or asked) says so in this result: the
      // orchestrator that changes the steps after the user's word and ends its turn would leave it standing "in progress" (blocked.js unmoved). Not for a task
      // made just now: its runner is started next.
      const unmoved = args.task !== undefined && task.status === 'active' && !quiet ? await Promise.resolve(host.unmoved?.(orchId, task.id)).catch(() => null) : null;
      return { task: task.id, title: task.title, status: task.status, steps: progress(task), runners: task.runnerIds, ...(task.nextRunner && { next_runner: task.nextRunner }), ...(task.blockedOn && { blocked_on: blockedView(task.blockedOn) }), ...leftNote(left), ...skippedNote(skippedNow), ...(unmoved && { nothing_moves: unmoved }) };
    },
    // Two jobs were merged (queue.js merge): the steps of the folded task move to the one that goes on, and the folded task is closed as cancelled with a
    // line saying where its work went, so the board holds the work once. A step already there (same text) is not copied.
    fold: async (orchId, fromId, intoId) => {
      const was = (await store.ledger(orchId)).tasks.find(item => item.id === fromId)?.blockedOn, done = await api.foldTasks(orchId, fromId, intoId);
      if (done && was) await sync(orchId, fromId, was);
      return done;
    },
    foldTasks: (orchId, fromId, intoId) => store.mutate(orchId, ledger => {
      const from = ledger.tasks.find(item => item.id === fromId), into = ledger.tasks.find(item => item.id === intoId);
      if (!from || !into || from === into) return null;
      const have = new Set(into.steps.map(step => step.text));
      for (const step of from.steps) if (!have.has(step.text) && into.steps.length < TASKS.steps) into.steps.push({ ...step });
      delete from.blockedOn; delete from.nextRunner;
      // The user's words about it go along (words.js).
      if (ledger.words?.[from.id]) { ledger.words[into.id] = [...ledger.words[into.id] ?? [], ...ledger.words[from.id]].sort((a, b) => a.at - b.at); delete ledger.words[from.id]; }
      settleSteps(from, 'cancelled'); // its open steps went to the task that goes on
      from.status = 'cancelled'; from.summary = flat(`Merged into "${into.title}".`, 300); from.closedAt ??= now(); from.updatedAt = now(); into.updatedAt = now();
      return { task: into.id, title: into.title };
    }),
    // A runner is put on a task as it starts (runner_start `task_id`): the task is looked up before anything is started.
    async find(orchId, token) { return pick((await store.ledger(orchId)).tasks, token, 'task').id; },
    // The task a follow-up goes to (runner_send / runner_start task_id): an open one, or a finished one however old (link opens it again). A cancelled one is refused with what to do.
    async usable(orchId, token) {
      const task = pick((await store.ledger(orchId)).tasks, token, 'task');
      if (!CLOSED.includes(task.status) || REUSABLE.includes(task.status)) return task.id;
      throw fault('CLOSED', `The task "${flat(task.title, 60).replaceAll('"', "'")}" was cancelled, so a follow-up does not go on that card: give "new_task" { title, steps } instead.`, 409);
    },
    // More steps for the same work on a task (runner_send / runner_start "steps" with task_id): added below the old ones.
    async addSteps(orchId, taskId, list, owner) {
      const count = await store.mutate(orchId, ledger => { const task = ledger.tasks.find(item => item.id === taskId); if (!task) throw fault('NOT_FOUND', 'No such task.', 404); const added = addSteps(task, list, now(), owner); task.updatedAt = now(); return added; });
      host.changed();
      return count;
    },
    // The user's removal of closed tasks, or ADE's after the keep time: the task, its reports (and their files) and what pointed at it go for good. An open task is never removed.
    async remove(orchId, { tasks, olderThan, all = false }) {
      const gone = [], reportIds = [];
      await store.mutate(orchId, ledger => {
        const named = new Set((tasks ?? []).map(token => pick(ledger.tasks, token, 'task').id));
        const dropped = ledger.tasks.filter(task => CLOSED.includes(task.status) && (all || named.has(task.id) || (olderThan !== undefined && (task.closedAt ?? 0) < olderThan)));
        if (tasks && dropped.length !== named.size) throw fault('CONFLICT', 'Only a closed task can be removed; one that is still open stays on the board.', 409);
        const ids = new Set(dropped.map(task => task.id));
        if (!ids.size) return;
        ledger.tasks = ledger.tasks.filter(task => !ids.has(task.id));
        for (const id of ids) delete ledger.words?.[id];
        for (const report of ledger.reports ?? []) if (ids.has(report.taskId)) reportIds.push(report.id);
        ledger.reports = (ledger.reports ?? []).filter(report => !ids.has(report.taskId));
        for (const runner of ledger.runners) if (ids.has(runner.taskId)) delete runner.taskId;
        gone.push(...ids);
      });
      if (gone.length) { await Promise.resolve(host.dropReports?.(orchId, reportIds)).catch(() => {}); await store.journal(orchId, { kind: 'task_removed', tasks: gone.length }); host.changed(); }
      return { removed: gone };
    },
    // Every orchestrator: closed tasks past the keep time (settings tasks.keepDays) are removed. Run at the start of the server and every hour.
    async sweep() {
      for (const entry of await store.list()) {
        if (entry.archivedAt) continue;
        const keep = await host.keepMs?.(entry.id); if (keep) await api.remove(entry.id, { olderThan: now() - keep }).catch(() => {});
        await settleClosed(entry.id).catch(() => {});
      }
    },
    // `reopen: false`: the runner joins a task that is closed on purpose (a handed-over chat's answered task is put on the board as done); only a follow-up reopens one.
    async link(orchId, taskId, runnerId, { reopen = true } = {}) {
      let was = null, reopened = '', left = [];
      await store.mutate(orchId, ledger => {
        const task = ledger.tasks.find(item => item.id === taskId), runner = ledger.runners.find(item => item.id === runnerId);
        if (!task || !runner) return;
        // A finished task (usable above) is open again for its follow-up: its old steps stay done, the new ones go below them, and the result it closed with
        // moves to its results (it used to be deleted, so a merge after a result wiped the result the user had not read yet).
        if (reopen && REUSABLE.includes(task.status)) {
          if (ledger.tasks.filter(item => !CLOSED.includes(item.status)).length >= TASKS.open) throw fault('TASK_LIMIT', `${TASKS.open} tasks are open. Close the ones that are done first.`, 409);
          archiveResult(ledger, task);
          reopened = task.status; task.status = 'active'; delete task.closedAt;
        }
        left = leave(ledger, task, [runnerId]);
        // Work given to a runner of a topic belongs to that topic unless it already has one: a follow-up made with runner_send new_task had none and stood
        // on the board as a card of its own (measured: 33 of the 70 tasks made after topics came were such follow-ups, merges most of them).
        if (runner.topicId && !task.topicId) task.topicId = runner.topicId;
        // A runner put on a task, or sent a message again (runner_send with task_id), does not end a wait for the USER: the user's card is what ends it, and the
        // orchestrator's follow-up must not close that card (seen: the board showed the task as in progress).
        const again = BLOCKED_USER.includes(task.blockedOn?.kind);
        // The runner a task is given to alone has its steps that nobody has yet: the board names who does each before it marks one (runner_start's
        // new_task, or steps added for it). On a shared task each runner's steps are named when they are added (runner_send) or when it marks them.
        if (task.runnerIds.every(id => id === runnerId)) for (const step of task.steps) if (!step.owner && !step.by && step.kind !== 'review' && (step.state === 'todo' || step.state === 'doing')) step.owner = runnerId;
        if (!task.runnerIds.includes(runnerId)) task.runnerIds.push(runnerId);
        if (task.nextRunner === runnerId) delete task.nextRunner;
        // A runner given more work on the task goes on with it: the wait it reported and that was held back (report) no longer stands.
        if (task.heldWait?.runner === runnerId) delete task.heldWait;
        // A task that waited for a runner place is worked on now. So is one that waited for something else: a runner put on it goes on with it, and the
        // wait is over (its card for the user and its recheck go with it).
        if (task.status === 'waiting' && !again) { task.status = 'active'; was = task.blockedOn ?? null; delete task.blockedOn; delete task.neglectedAt; }
        runner.taskId = taskId; task.updatedAt = now();
      });
      if (reopened) await store.journal(orchId, { kind: 'task', task: taskId, status: 'active', reopened });
      if (was) await sync(orchId, taskId, was);
      return { left };
    },
    // task_done, from a runner: what it reports is kept on its line of the ledger; its orchestrator reads it with the notice of the turn's end (runners.js).
    async report(caller, args) {
      const status = args.status === undefined ? 'done' : one(args.status, 'status', REPORT_STATUS), summary = flat(str(args.summary, 'summary', 1000), 1000);
      cleanCloseout(args.closeout); // a closeout that cannot be kept is refused now, while the runner can still fix it
      // `blocked_on`: the task is not over though this runner's part is (done), or the runner cannot go on (blocked): what the task waits for. The task stays
      // open, on waiting, with that reason on the board. A blocked report without one waits as an error.
      const wait = args.blocked_on;
      if (wait !== undefined && wait !== null) { if (status === 'failed') throw fault('INVALID_INPUT', '"blocked_on" goes with status done or blocked, not failed.'); blockedOn(wait, now(), null); }
      const told = richOutcome(args), ledgerNow = await store.ledger(caller.orch), mine = ledgerNow.runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId), mineTask = mine?.taskId ? ledgerNow.tasks.find(item => item.id === mine.taskId) : undefined;
      if (wait) { const gap = waitGap(wait, mineTask?.reportIds?.length ?? 0, mineTask?.reportIds?.length ? await host.pictures?.(caller.orch, mineTask.id) : undefined); if (gap) throw fault('INVALID_INPUT', gap); }
      // A result that closes (done, waiting for nothing) is read on its card: it says what to check and shows what its summary points at (rich.js resultGap).
      if (status === 'done' && !wait && mine) { const gap = resultGap({ check: told.check, summary, evidence: told.evidence, reports: mineTask?.reportIds?.length ?? 0 }); if (gap) throw fault('INVALID_INPUT', gap); }
      const choices = wait && BLOCKED_USER.includes(wait.kind) && wait.options !== undefined ? cardOptions(wait.options) : undefined;
      let waited = null, waitTask = '', heldOptions, heldKind = '', deferred = false;
      const entry = await store.get(caller.orch);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      let closed = null, ended = null;
      // The commits it made for its task, read before the ledger is written (git is slow): from its last report or its start, to its HEAD (changes.js).
      const before = (await store.ledger(caller.orch)).runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId);
      const mark = before?.taskId ? await Promise.resolve(host.markOf?.(caller, [before.lastHead, before.startHead].filter(Boolean))).catch(() => null) : null;
      const runner = await store.mutate(caller.orch, ledger => {
        const found = ledger.runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId);
        if (!found) throw fault('FORBIDDEN', 'This chat is not a runner of this orchestrator.', 403);
        found.report = { status, summary, ...(args.links?.length && { links: richLinks(args.links) }), ...told, at: now() };
        const own = found.taskId && ledger.tasks.find(item => item.id === found.taskId);
        if (mark?.to) {
          found.lastHead = mark.to;
          // A second report on the same task (blocked, then done) moves the end; the start stays where its work on the task began.
          const kept = own && (own.changes ?? []).find(item => item.runner === found.id), from = kept?.from ?? mark.from;
          if (own && from !== mark.to) own.changes = [...(own.changes ?? []).filter(item => item.runner !== found.id), { runner: found.id, root: mark.root, branch: mark.branch, from, to: mark.to }];
        }
        // Done: the steps it was on are done too (on a shared task only its own, the others may still be working). When it is the task's only runner,
        // so is what it never marked (the work is over either way).
        const task = status === 'done' && found.taskId ? ledger.tasks.find(item => item.id === found.taskId) : undefined;
        // It waits for something: its own task, when no other runner is still on it (with one still working, that one's report may change what the task
        // waits for). Runners that already reported do not count: a task keeps every runner it ever had, so a third runner's question on a task whose two
        // earlier runners had finished was dropped, and the task stood "in progress" with no card for a day (seen: beta27 배포, its Hub note runner).
        const busy = own ? othersOnIt(ledger, own, found.id) : false;
        const stops = status === 'blocked' || (status === 'done' && wait);
        const waits = own && !CLOSED.includes(own.status) && !busy && stops;
        // With another runner still on it, the wait is held on the task and put on it once nobody works on it any more (below, on a later report).
        if (own && !CLOSED.includes(own.status) && busy && wait) deferred = true, own.heldWait = { runner: found.id, wait: blockedOn(wait, now(), null), ...(choices && { options: choices }), at: now() };
        else if (own?.heldWait?.runner === found.id) delete own.heldWait;
        // Another runner's held wait: this report leaves nobody working on the task, so the task waits for it now instead of closing or standing in progress.
        const held = !waits && own && !CLOSED.includes(own.status) && own.heldWait && own.heldWait.runner !== found.id && !busy ? own.heldWait : null;
        if (task && !CLOSED.includes(task.status)) {
          // Every runner of the task has reported it done (since the task was made): ADE closes it now. Left to the orchestrator, the task stayed
          // "in progress" and the user was told only after one more of its turns. On a shared task a runner finishes only the steps it started.
          const over = task.runnerIds.every(id => { const item = ledger.runners.find(other => other.id === id); return item?.report?.status === 'done' && item.report.at >= task.createdAt; });
          const alone = task.runnerIds.length <= 1;
          // A step it was on is done. One never started is not: it used to be marked done with the task, so the board showed work nobody did as done
          // (seen: the user's check and a cleanup step). When the task closes, such a step is skipped (the orchestrator is told which, runners.js).
          for (const step of task.steps) if (step.kind !== 'review' && step.state === 'doing' && (over || alone || step.by === found.id)) step.state = 'done';
          task.updatedAt = now();
          if (over && !waits && !held) {
            if (task.blockedOn) ended = structuredClone(task.blockedOn);
            delete task.blockedOn; delete task.nextRunner;
            Object.assign(task, { status: 'done', closedAt: now() });
            settleSteps(task, 'done');
            if (task.runnerIds.length <= 1 || !task.summary) { task.summary = summary; if (args.links?.length) task.links = richLinks(args.links); delete task.check; delete task.unverified; delete task.evidence; delete task.outcome; Object.assign(task, told); }
            // What the user has to check is a step of the task until they answer it; a result with nothing to check ([]) needs no answer.
            if (task.check?.length) reviewStep(task, now(), task.check[0]);
            closed = structuredClone(task);
          }
        }
        if (waits) {
          waited = own.blockedOn ? structuredClone(own.blockedOn) : null; waitTask = own.id;
          own.status = 'waiting'; own.blockedOn = blockedOn(wait ?? { kind: 'error', what: summary }, now(), own.blockedOn); own.updatedAt = now();
        } else if (held) {
          waited = own.blockedOn ? structuredClone(own.blockedOn) : null; waitTask = own.id; heldOptions = held.options; heldKind = held.wait.kind;
          own.status = 'waiting'; own.blockedOn = { ...held.wait, since: now() }; own.updatedAt = now();
          delete own.heldWait;
        }
        return { ...found };
      });
      if (waitTask) await sync(caller.orch, waitTask, waited, { options: heldKind ? heldOptions : choices });
      else if (closed && ended) await sync(caller.orch, closed.id, ended);
      await store.journal(caller.orch, { kind: 'runner_report', runner: runner.id, status, summary: flat(summary, 300), ...(runner.taskId && { task: runner.taskId }) });
      if (closed) await store.journal(caller.orch, { kind: 'task', task: closed.id, title: closed.title, status: 'done', summary: flat(closed.summary, 300), by: 'ade' });
      // Done or failed: it edits nothing more. Blocked: it goes on once it has what it lacks, so it keeps what it holds.
      if (status !== 'blocked') await host.released?.(caller.orch, runner.id);
      // What the user is told: a task that closed, or a runner that could not go on. A wait for the user is told by its card in 확인 필요 (blocked.js), not twice.
      // A wait for a time or someone else's answer is a plain wait too (its recheck tells the orchestrator): only a stop with no such reason is a failure notice.
      const userTurn = Boolean(waitTask) && [...BLOCKED_USER, ...BLOCKED_TIMED].includes(heldKind || wait?.kind);
      host.changed(closed ? [{ kind: 'done', orchId: caller.orch, title: entry.title, reason: 'done', detail: closed.title, taskId: closed.id }]
        : status === 'done' || userTurn ? [] : [{ kind: 'failed', orchId: caller.orch, title: entry.title, runner: runner.title, reason: status === 'blocked' ? 'blocked' : 'error', detail: flat(summary, 160) }]);
      // A finished session adds what it learned to its topic. A blocked one goes on, and says it when it is done.
      const kept = status === 'blocked' ? null : await Promise.resolve(host.closeout?.(caller, args.closeout, { summary, status, outcome: doneLine({ outcome: told.outcome, summary }) })).catch(() => null);
      return { recorded: status, ...(kept && { topic: kept.topic, closeout: kept.folded ? 'kept and folded into what is understood' : 'kept' }), note: deferred ? 'Another runner is still on your task, so ADE did not put it on waiting yet: it does once the other runners have reported, and your orchestrator is told now. End your turn now.' : wait && !waitTask ? 'Your task is closed, so ADE did not put it on waiting: your orchestrator reads this and decides what it waits for. End your turn now.' : 'Your orchestrator reads this when your turn ends. End your turn now; do not repeat the result in a message.' };
    },
    // task_step, from a runner: it marks the steps of its own task as it goes (the board shows them), or adds one it found it needs.
    async step(caller, args) {
      const entry = await store.get(caller.orch);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      const state = args.state === undefined ? undefined : one(args.state, 'state', STEP_STATE), added = args.add === undefined ? undefined : flat(str(args.add, 'add', 300), 300);
      if (args.step === undefined && added === undefined) throw fault('INVALID_INPUT', 'Name a step by its number ("step") with a "state", or add one ("add").');
      if (args.step !== undefined && (!Number.isInteger(args.step) || args.step < 1)) throw fault('INVALID_INPUT', '"step" is the step\'s number, from 1.');
      // `note`: one line on what it does in that step or what it found, shown under the step's name on the board.
      const said = args.note === undefined || args.note === null || args.note === '' ? undefined : flat(str(args.note, 'note', STEP.note), STEP.note);
      if (args.step !== undefined && state === undefined && said === undefined) throw fault('INVALID_INPUT', `Give the step a "state": ${STEP_STATE.join(', ')}.`);
      const task = await store.mutate(caller.orch, ledger => {
        const runner = ledger.runners.find(item => item.id === caller.chatId && item.projectId === caller.projectId);
        if (!runner) throw fault('FORBIDDEN', 'This chat is not a runner of this orchestrator.', 403);
        const found = runner.taskId && ledger.tasks.find(item => item.id === runner.taskId);
        if (!found) throw fault('NOT_FOUND', 'You are on no task with steps. Just do the work.', 404);
        if (CLOSED.includes(found.status)) throw fault('CLOSED', 'Your task is closed already.', 409);
        if (args.step !== undefined) {
          const step = found.steps[args.step - 1];
          if (!step) throw fault('NOT_FOUND', `Your task has ${found.steps.length} steps.`, 404);
          // The user's check of a result is theirs: it ends with their answer on the board, not with a runner's mark.
          if (step.kind === 'review') throw fault('INVALID_INPUT', `Step ${args.step} is the user's check of a result; it ends with their answer. Leave it as it is.`);
          // Runners sharing a task (one per repository) each mark their own steps: a step another runner marked is theirs, and one nobody started
          // is not skipped by a runner whose work it is not (measured: each runner marked the other repository's step skipped).
          const shared = found.runnerIds.length > 1, mine = !step.by || step.by === runner.id;
          if (shared && !mine) throw fault('INVALID_INPUT', `Step ${args.step} is another runner's work on this task; leave it as it is.`);
          if (shared && state === 'skipped' && !step.by) throw fault('INVALID_INPUT', `Other runners share this task: skip only a step you started. Leave step ${args.step} to the runner whose work it is.`);
          if (state !== undefined) { step.state = state; step.by = runner.id; }
          if (said !== undefined) step.note = said;
        }
        if (added !== undefined) {
          if (found.steps.length >= TASKS.steps) throw fault('INVALID_INPUT', `A task holds up to ${TASKS.steps} steps.`);
          found.steps.push({ text: added, state: args.step === undefined && state ? state : 'todo', owner: runner.id, ...(args.step === undefined && said !== undefined && { note: said }) });
        }
        found.updatedAt = now();
        return structuredClone(found);
      });
      host.changed();
      // The amendments its orchestrator sent while it worked wait for this step (mailbox.js): the runner pauses here anyway, so it reads them in this result.
      const mail = await Promise.resolve(host.mail?.(caller)).catch(() => null);
      return { steps: progress(task), ...(mail && mail) };
    },
    // The steps as a runner reads them under its task (runners.js), numbered for task_step. Empty when it has no task with steps.
    async stepsText(orchId, taskId) {
      const task = taskId && (await store.ledger(orchId)).tasks.find(item => item.id === taskId);
      if (!task?.steps.length) return '';
      return `Steps of your task (mark each with task_step as you start and finish it):\n${task.steps.map((step, index) => `${index + 1}. [${step.state === 'done' ? 'x' : step.state === 'doing' ? '~' : step.state === 'skipped' ? '-' : ' '}] ${step.kind === 'review' ? `the user's check of the result (not yours): ${step.text}` : step.text}`).join('\n')}`;
    },
    async decide(orchId, args) {
      const text = flat(str(args.decision, 'decision', 600), 600), task = args.task_id === undefined ? undefined : await api.find(orchId, args.task_id);
      // `settles`: the answered card this decision came from. Its line and the pictures of what the user chose (`picked`) are kept on the card's record, so the
      // work's screen can string the user's decisions together, each with their own words and what they chose (web orchestration/decision-chain.ts).
      const picked = args.picked === undefined ? undefined : richEvidence(args.picked, 'picked');
      if (picked && args.settles === undefined) throw fault('INVALID_INPUT', '"picked" goes with "settles": the answered card whose choice the pictures show.');
      let settled;
      if (args.settles !== undefined) {
        const token = str(args.settles, 'settles', 128);
        settled = await store.mutate(orchId, ledger => {
          const answered = (ledger.asks ?? []).filter(ask => ask.state === 'answered' && (ask.kind ?? 'question') === 'question');
          const found = token === 'last' ? answered.filter(ask => !ask.settled).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))[0] : answered.filter(ask => ask.id === token || (token.length >= 4 && ask.id.startsWith(token)));
          const ask = Array.isArray(found) ? (found.length === 1 ? found[0] : undefined) : found;
          if (!ask) return null;
          ask.settled = { text: flat(text, RICH.result), at: now(), ...(picked && { picked }) };
          return ask.id;
        });
        if (!settled) throw fault('NOT_FOUND', token === 'last' ? 'No answered card is left to settle: every answer of the user already has its decision, or none was answered yet.' : `No answered card matches "${token}" (or more than one does). "last" names the one the user answered most recently.`, 404);
      }
      await store.journal(orchId, { kind: 'decision', text, ...(task && { task }), ...(settled && { ask: settled }) });
      host.changed();
      return { logged: true, ...(settled && { settled }) };
    },
    decisions: async (orchId, limit = TASKS.decisions) => (await store.readJournal(orchId, 400)).filter(item => item.kind === 'decision').slice(-limit).map(item => ({ at: item.at, text: item.text, ...(item.task && { task: item.task }) })),
    // What an orchestrator reads back: the open tasks in full, the last closed ones by name, the decisions.
    async view(orchId) {
      const ledger = await store.ledger(orchId), open = ledger.tasks.filter(task => !CLOSED.includes(task.status));
      // The finished ones too, with their last result in a line: more of the same work goes on that task (it opens again however old), so it must be findable.
      const closed = ledger.tasks.filter(task => CLOSED.includes(task.status)).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)).slice(0, 15);
      return { tasks: open.map(task => ({ id: task.id, title: task.title, status: task.status, steps: task.steps.map(step => `[${step.state === 'done' ? 'x' : step.state === 'doing' ? '~' : step.state === 'skipped' ? '-' : ' '}] ${step.kind === 'review' ? `user's check: ${step.text}` : step.text}`), runners: task.runnerIds, ...(task.nextRunner && { next_runner: task.nextRunner }), ...(task.summary && { summary: task.summary }), ...(task.blockedOn && { blocked_on: blockedView(task.blockedOn) }),
        ...((ledger.reports ?? []).some(report => report.taskId === task.id) && { reports: ledger.reports.filter(report => report.taskId === task.id).map(report => ({ id: report.id, title: report.title, by: report.by.kind === 'runner' ? report.by.id : 'you', blocks: report.blocks })) }) })),
        closed: closed.map(task => ({ id: task.id, title: task.title, status: task.status, ...(task.summary && { result: flat(task.summary, 100) }), ...(openReview(task) && { user_check: 'open' }) })), decisions: await api.decisions(orchId) };
    },
    // What the window draws. `asks` holds the settled questions too: what the user decided belongs to the task's history.
    async board(orchId) {
      const ledger = await store.ledger(orchId), runners = await host.runners(orchId);
      // Each topic's name and tasks ride on the board too: when the window has not read the topics' records (orch/topics failed, or its answer was overtaken)
      // a card was titled by its first task ("시안과 다른 점 점검" for the whole redesign) and the tasks it holds through its runners scattered as cards of their own.
      const named = await Promise.resolve(host.topicNames?.(orchId)).catch(() => null) ?? [];
      const topics = named.map(topic => ({ id: topic.id, title: topic.title, taskIds: ledger.tasks.filter(task => task.topicId === topic.id || (!task.topicId && ledger.runners.some(runner => runner.taskId === task.id && runner.topicId === topic.id))).map(task => task.id) }));
      return { id: orchId, rev: ledger.rev, ...(topics.length && { topics }), tasks: shownTasks(ledger.tasks, runners), runners, asks: ledger.asks, reports: ledger.reports ?? [], unread: unreadOf(ledger, await store.seen(orchId)), decisions: await api.decisions(orchId, 20), config: await store.config(orchId), ...await host.places?.(orchId, runners), ...await host.spending?.(orchId), ...await host.efficiency?.(orchId),
        totals: { costUsd: runners.reduce((sum, item) => sum + (item.costUsd ?? 0), 0), turns: runners.reduce((sum, item) => sum + (item.turns ?? 0), 0) } };
    }
  };

  const text = { type: 'string' };
  const linkItem = { type: 'object', properties: { label: text, url: text, report: text, task: text }, required: ['label'], additionalProperties: false };
  const EVIDENCE_SCHEMA = { type: 'object', properties: { report: text, blocks: { type: 'array', items: { type: 'integer' } } }, required: ['report', 'blocks'], additionalProperties: false };
  // What a result tells the user beside its summary (rich.js outcome), shown on its card and counted on its line.
  const OUTCOME_SCHEMA = { outcome: text, check: { type: 'array', items: text }, unverified: { type: 'array', items: text }, evidence: EVIDENCE_SCHEMA };
  const OUTCOME_HELP = `outcome: ONE line of what is in place now that it is done, in the user's language, not the steps you took ("설정 화면에 다크 모드 토글이 있음 (PR #12)", up to ${RICH.result} characters): the user's overview of the work lists it under what is done; without it the summary's first sentence is used. check: what the user should look at to accept the result, up to ${RICH.points} short lines (${RICH.point} characters each) saying what and where (a screen, a pull request, a command and what it shows), [] when there is nothing for them to look at; never proof of your own step (a merge commit, a PR's merged state, git log): that is the summary's; unverified: what you could not check, or left undone, that the user should know before accepting it (up to ${RICH.points} lines; [] when nothing is, which also clears it on a card), kept out of the summary so it stands apart on the card; never what you were told not to do or kept as told (no deploy or release, branches and worktrees kept, tests not run again after a clean merge): the card leaves those out; evidence: { report, blocks } the report blocks (1 to ${RICH.evidence} numbers: a picture, a diff, the numbers) that show the result, drawn on its card. The user decides from the result's card whether to clear it or look closer, without opening the report.`;
  const BLOCKED_SCHEMA = { type: 'object', properties: { kind: { type: 'string', enum: BLOCKED.kinds }, what: text, summary: text, steps: { type: 'array', items: { type: 'object', properties: { text, command: text }, required: ['text'], additionalProperties: false } }, then: { type: 'array', items: text }, note: text, links: { type: 'array', items: linkItem }, detail: text, facts: { type: 'array', items: { type: 'object', properties: { label: text, value: text, sub: text, tone: { type: 'string', enum: ['ok', 'warn', 'err', 'info'] } }, required: ['label', 'value'], additionalProperties: false } }, evidence: { type: 'object', properties: { report: text, blocks: { type: 'array', items: { type: 'integer', minimum: 1 } } }, required: ['report', 'blocks'], additionalProperties: false }, who: text, recheck_at: text, options: { type: 'array', items: { type: 'object', properties: { label: text, description: text, recommended: { type: 'boolean' } }, required: ['label'], additionalProperties: false } } }, required: ['kind', 'what'], additionalProperties: false };
  const BLOCKED_HELP = `{ kind, what, summary?, detail?, facts?, evidence?, steps?, then?, note?, links?, who?, recheck_at?, options? }. kind: user_decision (only the user can decide: what is the title of the question, a noun phrase of up to ${RICH.title} characters; options: 2 to 6 choices each with a one-line description, recommended: true on your recommendation; the card is all the user reads, so give summary (one line of what hangs on it) and detail (what changed, what was checked and what was not, what each choice costs: shown right under the summary as one explanation, up to ${RICH.detail} characters; anything longer goes in a report you link or show with evidence), facts for the deciding numbers (up to ${RICH.facts}, each { label, value, sub? }: label and value up to 24 characters, sub up to 40), and evidence { report, blocks } (1 to ${RICH.evidence} block numbers) for the pictures or the diff that decide: ADE refuses a decision that sends the user to a report in words, that is about pictures of the task's reports and shows none, or that comes with no grounds at all), user_action (the user has to do ONE thing themselves that ends with a click, such as logging in or entering a token; to have them check something and tell you whether it works, use user_decision with the outcomes as options, never user_action: what is the title of the thing to do ("GitHub 다시 로그인"), summary one line on why, steps [{ text, command? }] the user can follow (a command is shown in a box with a copy button: never inside the text), then what happens after in short phrases, note anything else; they get a card with a "done" button and a box for their own words; links: chips that open a report, a task or an https page), for both a title longer than ${RICH.title} characters is refused, until_time (it waits for a time: recheck_at is that time), external (someone else has to answer or act: who, what; ADE has you look again at recheck_at, by default in ${BLOCKED.defaultMinutes} minutes, then at the same gap, and asks the user after ${BLOCKED.rechecks} checks without a result), error (it cannot go on, such as an expired login: what). The user's cards are shown in 확인 필요; what and who are read by the user, so write them in their language, short.`;
  // task_upsert is the orchestrator's: the card's fields and their limits are written once, in ask_user (inbox.js), and a runner's task_done carries the full text.
  // The numbers that refused calls in real runs (facts label and value 24, sub 40, evidence blocks, the title) stay here.
  const BLOCKED_HELP_SHORT = `{ kind, what, summary?, detail?, facts?, evidence?, steps?, then?, note?, links?, who?, recheck_at?, options? }. kind: user_decision (only the user can decide: what is the title of the card, a noun phrase of up to ${RICH.title} characters; options with recommended: true on yours; summary, detail (up to ${RICH.detail} characters), facts (up to ${RICH.facts}, each { label, value, sub? }: label and value up to 24 characters, sub up to 40) and evidence { report, blocks } (1 to ${RICH.evidence} block numbers) are the card's fields exactly as ask_user describes them, and ADE refuses it for the same reasons), user_action (the user has to do ONE thing themselves that ends with a click, such as logging in: what is its title, summary says why, steps [{ text, command? }], then; to have them check something and tell you whether it works, use user_decision with the outcomes as options), until_time (recheck_at is that time), external (someone else has to answer or act: who, what; ADE has you look again at recheck_at, by default in ${BLOCKED.defaultMinutes} minutes, then at the same gap, and asks the user after ${BLOCKED.rechecks} checks without a result), error (it cannot go on, such as an expired login: what). The user reads what and who, in their language, short.`;
  const OUTCOME_HELP_SHORT = `outcome: ONE line of what is in place now (up to ${RICH.result} characters, the user's language); check: what the user should look at to accept it, up to ${RICH.points} short lines (${RICH.point} characters each), [] when nothing; unverified: what you could not check or left undone, up to ${RICH.points} lines, [] when nothing; evidence: { report, blocks } (1 to ${RICH.evidence} block numbers) that show the result.`;
  // A task the orchestrator changes or notes in a turn gets the user's words of that turn (words.js).
  const about = async (orchId, change) => {
    const made = await change;
    await host.noted?.(orchId, made.task);
    return made;
  };
  defineTool({ name: 'task_upsert', roles: ['orchestrator'],
    description: `Record or update a task on the user's board: one task per piece of work on one subject (not one per request), with its steps as a to-do list (up to ${TASKS.steps}). Without "task" a new one is made (it needs a title) and its id is returned; with "task" (an id from overview, or its first 4+ characters) only what you name changes. steps replaces the whole list: send every step each time, each { text, state } with state ${STEP_STATE.join(', ')} (default todo). status: ${TASK_STATUS.join(', ')} (waiting: on the user or on a queued job). blocked_on: why a task that stops is stopped, so the board shows the reason and the right thing follows; it puts the task on waiting. ${BLOCKED_HELP_SHORT} Pass null to clear it (any other status ends the wait too), except a wait for the user: that ends with their answer on the card; only when they told you in chat, say what in user_said. A task on waiting always needs blocked_on. runners: the runner ids working on it. next_runner: a runner that is busy with another task and should take this one when it is free (it knows this code, or one runner per folder): the board shows it as that runner's next work instead of a task nobody holds, and the task may stay on waiting without blocked_on. It sends nothing and puts nobody on the task: when that runner is free, give it the task with runner_send task_id. It is cleared once that runner is on the task, the task closes, or the runner is retired; null clears it. summary: ONE line on the outcome when you close it (up to ${RICH.result} characters: a longer one is refused; what more there is goes in a report); links: chips that open a report, a task or an https page ({ label, report | task | url }). When you close a task yourself (status done with a summary), give what a runner's task_done gives: ${OUTCOME_HELP_SHORT} Keep it current while runners work: it is what the user watches instead of this chat.`,
    inputSchema: { type: 'object', properties: { task: text, title: text, status: { type: 'string', enum: TASK_STATUS }, steps: { type: 'array', items: { type: 'object', properties: { text, state: { type: 'string', enum: STEP_STATE } }, required: ['text'], additionalProperties: false } }, runners: { type: 'array', items: text }, next_runner: { anyOf: [text, { type: 'null' }] }, summary: text, links: { type: 'array', items: linkItem }, user_said: text, blocked_on: { anyOf: [BLOCKED_SCHEMA, { type: 'null' }] }, ...OUTCOME_SCHEMA }, additionalProperties: false },
    run: (caller, args) => about(caller.orch, api.upsert(caller.orch, args.summary === undefined ? args : { ...args, summary: line(args.summary, 'summary', RICH.result, 'a report') })) });
  defineTool({ name: 'decision_log', roles: ['orchestrator'],
    description: 'Note a decision worth remembering beyond this conversation: what the user decided, a constraint you learned, why a runner or a model was chosen. One or two sentences (up to 600 characters). overview returns the latest ones, so they survive a compaction or a restart of this chat. task_id: the task it belongs to, if any. settles: when the decision is what the user settled by answering a card (they chose, approved or ruled something out), "last" for the card they answered most recently, or its id: the decision then is ONE line of what is now fixed, and the screen of the work shows it under their own words in the line of what they decided. picked: with settles, the pictures of what they chose as { report, blocks } (1 to 6 blocks of one report: only the chosen ones, never the ones they passed over).',
    inputSchema: { type: 'object', properties: { decision: text, task_id: text, settles: text, picked: EVIDENCE_SCHEMA }, required: ['decision'], additionalProperties: false },
    run: async (caller, args) => {
      const made = await api.decide(caller.orch, args);
      if (args.task_id !== undefined) await host.noted?.(caller.orch, await api.find(caller.orch, args.task_id));
      return made;
    } });
  defineTool({ name: 'orchestrator_rename', roles: ['orchestrator'],
    description: 'Give this orchestrator a short name (up to about 20 characters, in the user\'s language) that says what the conversation is about, as soon as the work is clear. It is the name in the user\'s list and tabs; change it only when the subject really changes, and never when the user named it themselves.',
    inputSchema: { type: 'object', properties: { name: text }, required: ['name'], additionalProperties: false },
    run: async (caller, args) => { const renamed = await store.update(caller.orch, { title: args.name }); host.changed(); return { name: renamed.title }; } });
  defineTool({ name: 'task_step', roles: ['runner'],
    description: `Mark a step of your task on the user's board: step (its number, from 1) and state ${STEP_STATE.join(', ')}. Mark a step doing when you start it and done when it is finished; the user follows your progress here. add: a step the work turned out to need (state todo, or the state you give without a step). note: one short line shown under the step, what you do in it or what it found (up to ${STEP.note} characters); give it with the state as you start a step.`,
    inputSchema: { type: 'object', properties: { step: { type: 'integer' }, state: { type: 'string', enum: STEP_STATE }, add: text, note: text }, additionalProperties: false },
    run: (caller, args) => api.step(caller, args) });
  defineTool({ name: 'task_done', roles: ['runner'],
    description: `Tell your orchestrator that your task is over, once per round of work (after follow-up work, or a check that settles a point you listed as unverified, call it again with check and unverified as they stand now): status ${REPORT_STATUS.join(', ')} (default done; blocked: you cannot go on without something), and a summary of ONE line (what was done, or what stops you: up to ${RICH.result} characters, a longer one is refused; the proof and the detail go in your report, and the links in "links"). Done and failed release what you claimed. ${OUTCOME_HELP} With status done and no blocked_on, check is required, and a summary that sends the user to your report needs evidence. blocked_on: when your part is finished or you are stopped, but the task is not over because of something that is not yours to do, say what it waits for: ${BLOCKED_HELP} For example, a draft is ready and the user has to approve it: status done with blocked_on { kind: user_decision, what: "Approve the draft" }; the task then stays open on the board with that reason instead of closing as done. Without blocked_on, done closes the task and blocked leaves it waiting as an error. Call it last, after the report blocks and after committing as your task's finish line says, then end your turn.`,
    inputSchema: { type: 'object', properties: { status: { type: 'string', enum: REPORT_STATUS }, summary: text, links: { type: 'array', items: linkItem }, ...OUTCOME_SCHEMA, blocked_on: BLOCKED_SCHEMA, closeout: { type: 'object', description: 'Only when you work on a topic (your first message holds its context): what the next session on it should start from. decided: lines (what was decided, and by whom: the user, or you). learned: [{ fact, evidence }], only what you checked (a file and line, a command and its result). pitfalls: lines (what did not work). open: lines (what is not done or not known). details: free text for what is too small for the above (what you tried, a number, an odd file). none: a reason, when there is nothing worth adding. pack_feedback: what in your context was wrong or missing. Short: a few lines each.', additionalProperties: true } }, required: ['summary'], additionalProperties: false },
    run: (caller, args) => api.report(caller, { ...args, summary: line(args.summary, 'summary', RICH.result, 'a report (report_block) and "links"') }) });
  return api;
}
