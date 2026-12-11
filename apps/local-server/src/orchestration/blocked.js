// Why a task waits, and what follows from it (docs/ORCHESTRATOR.md, "멈춘 이유"). A task that stops carries `blockedOn` (ledger.js): the board shows the reason,
// and ADE does what the reason needs, so a wait is never left for someone to remember:
//   user_decision, user_action   one card in 확인 필요 (inbox.js blockCard) in the orchestrator's name: the answer or the click reaches the orchestrator as the
//                                user's message, and the task is active again (settled). A card the user closes ends the wait too.
//   until_time                   a recheck in the queue (queue.js, `task_recheck`) at that time; then the wait is over and the orchestrator is told to go on.
//   external                     a recheck every `everyMs`; each one asks the orchestrator to look. After BLOCKED.rechecks checks without a result the
//                                task goes to the user (a card), who decides whether to go on waiting.
//   error                        shown on the board while the orchestrator deals with it (the runner's blocked notice already told it). One that nobody dealt with
//                                for STUCK.minutes goes to the user as a decision (sweep): retry or close it. The same for a runner's report of a failure or a stop
//                                that left its task with no reason to wait. The screen has no state for trouble: what is stuck is in progress until it asks.
// Nothing here starts a conversation with the user: the orchestrator is told, and the user is asked only through the same cards as everything else.
// A recheck costs one turn of the orchestrator: it is told through the waker (wake.js, capped per hour), it does not run while an overall spending rule
// holds (it is tried again by the queue, six times), and the number of checks is bounded.
//   host: what the local server lends this module
//     stopped(orchId)               -> true while a spending rule for the orchestrator as a whole holds (limits.js)
//     note(orchId, key, line)       a line for the orchestrator's next notice (wake.js)
//     busy(orchId)                  -> the ids of the runners at work now (runners.js): a task none of them is on is not in progress
//     orchBusy(orchId)              -> true while the orchestrator's own turn is under way (it may be about to put a runner on the task)
//     changed(events?)              tells the windows
import { fault } from '../files.js';
import { BLOCKED, BLOCKED_TIMED, BLOCKED_USER } from './ledger.js';

// hours: a task on waiting with no reason; idleMinutes: an open (active) task with no runner on it, which is never meant to last (blocked.js sweep);
// leftMinutes: the same task when its orchestrator has ended a turn since it went quiet (it had its say and left the task as it was), so nothing else will move it.
export const NEGLECT = { hours: 12, idleMinutes: 30, leftMinutes: 5, everyMs: 2 * 60_000 };
// minutes: how long a stop (a runner's failed or blocked report, or a task on waiting as an error) may stand unhandled before the user is asked.
export const STUCK = { minutes: 30 };
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const iso = at => new Date(at).toISOString();
const quoted = text => clip(text, 120).replaceAll('"', "'");

export function createBlocked({ store, inbox, queue, host, now = Date.now }) {
  const find = async (orchId, taskId) => (await store.ledger(orchId)).tasks.find(item => item.id === taskId);
  const key = taskId => `recheck\0${taskId}`;
  // The card and the recheck a task's wait needs, and the end of the ones it no longer needs. Called after every change of a wait (ledger.js `blocked` host).
  async function sync(orchId, taskId, before, { options } = {}) {
    const task = await find(orchId, taskId), wait = task?.blockedOn;
    if (wait && BLOCKED_USER.includes(wait.kind)) await inbox.blockCard(orchId, { taskId, taskTitle: task.title, kind: wait.kind, who: wait.who, what: wait.what, options, extra: Object.fromEntries(['summary', 'detail', 'facts', 'evidence', 'steps', 'then', 'note', 'links'].filter(key => wait[key] !== undefined).map(key => [key, wait[key]])) });
    else await inbox.withdraw(orchId, taskId);
    if (wait && BLOCKED_TIMED.includes(wait.kind)) await queue.addRecheck(orchId, { task: taskId, dueAt: wait.recheckAt, note: `${wait.who ? `${wait.who}: ` : ''}${wait.what}` });
    else await queue.cancelRecheck(orchId, taskId);
  }
  // The task goes to the user: its wait becomes a decision (the card follows).
  // `stuckBy`: the report time of a stop with no wait on the task (it is put on waiting for the user, and not asked about again until a newer report).
  async function escalate(orchId, taskId, what, options, stuckBy) {
    let before = null, done = false;
    await store.mutate(orchId, ledger => {
      const task = ledger.tasks.find(item => item.id === taskId);
      if (!task || (!task.blockedOn && !stuckBy) || ['done', 'failed', 'cancelled'].includes(task.status)) return;
      before = task.blockedOn ? structuredClone(task.blockedOn) : null; done = true;
      task.blockedOn = { kind: 'user_decision', what: clip(what, 300), ...(task.blockedOn?.who && { who: task.blockedOn.who }), since: now() };
      if (stuckBy) task.stuckAskedAt = stuckBy;
      task.status = 'waiting'; task.updatedAt = now();
    });
    if (!done) return;
    await store.journal(orchId, { kind: 'task_blocked', task: taskId, on: 'user_decision', what: clip(what, 200), escalated: true, ...(stuckBy && { stuck: true }) });
    await sync(orchId, taskId, before, { options });
  }
  const asking = (what, who, tail) => `${clip(what, 200)}${who ? ` (${who})` : ''}: ${tail}`;
  const ESCALATION = ['계속 기다리기', '그만두기'].map(label => ({ label }));
  const RETRY = ['다시 시도', '닫기'].map(label => ({ label }));
  const RESUME = ['이어서 진행', '닫기'].map(label => ({ label }));
// Who is at each open task of an orchestrator, read once for the sweep, the board and a tool's result, so the three never disagree:
  //   nobody(task)   it is open (active, no reason to wait) and nothing moves it: none of its runners has a turn under way, asks the user or is sent something,
  //                  nothing is queued or planned for it, and no question about it is open.
  //   left(task)     nobody, and its orchestrator is not in a turn now and has ended one since the task went quiet: it had its say and left the task as it
  //                  was (seen: it took the user's answer, changed the steps, asked what to do next in words and ended its turn; the task stood "in progress"
  //                  with every step still to do and both runners resting, and nothing was due to tell anyone for 30 minutes).
  async function watch(orchId) {
    // Something queued for the task (a start that waits for a place, a message to its runner) is a reason too.
    const ledger = await store.ledger(orchId), jobs = (await queue.board(orchId)).filter(job => job.status === 'waiting'), queued = new Set(jobs.map(job => job.taskId).filter(Boolean)), sends = new Set(jobs.filter(job => job.tool === 'runner_send').map(job => job.target));
    // So is a runner named to take it next (task_upsert next_runner) that is still there: it waits for that runner to be free.
    const gone = new Set(ledger.runners.filter(runner => runner.state === 'archived').map(runner => runner.id));
    const planned = task => Boolean(task.nextRunner) && ledger.runners.some(runner => runner.id === task.nextRunner) && !gone.has(task.nextRunner);
    const busy = await Promise.resolve(host.busy?.(orchId)).catch(() => null) ?? new Set();
    const askers = new Set((await inbox.waiting(orchId).catch(() => null))?.byRunner.keys() ?? []);
    const following = await Promise.resolve(inbox.following?.(orchId, ledger.tasks)).catch(() => null) ?? new Set();
    const askedAbout = new Set((ledger.asks ?? []).filter(ask => ask.state === 'open' || ask.state === 'queued').map(ask => ask.taskId ?? ask.about).filter(Boolean));
    const quietSince = task => Math.max(task.updatedAt ?? 0, ...ledger.runners.filter(runner => task.runnerIds.includes(runner.id)).map(runner => runner.lastTurnAt ?? runner.startedAt ?? 0));
    // still(task): the same without the word of the user the orchestrator is taking up (following): inside that very turn it is what the orchestrator must act on.
    const still = task => task.status === 'active' && !task.blockedOn && !task.runnerIds.some(id => busy.has(id) || askers.has(id) || sends.has(id)) && !queued.has(task.id) && !planned(task) && !askedAbout.has(task.id);
    const nobody = task => still(task) && !following.has(task.id);
    const turning = Boolean(await Promise.resolve(host.orchBusy?.(orchId)).catch(() => false)), ended = inbox.turnEndedAt?.(orchId) ?? 0;
    const left = task => nobody(task) && !turning && ended > quietSince(task);
    return { ledger, queued, sends, gone, planned, quietSince, still, nobody, left };
  }
  const openSteps = task => (task?.steps ?? []).filter(step => step.kind !== 'review' && (step.state === 'todo' || step.state === 'doing')).map(step => `"${clip(step.text, 60).replaceAll('"', "'")}"`);
  return {
    sync,
    // The open tasks nothing moves and their orchestrator left that way (watch): the board shows them stopped, not in progress.
    async left(orchId) { const seen = await watch(orchId); return new Set(seen.ledger.tasks.filter(seen.left).map(task => task.id)); },
    // What task_upsert adds to its result when it leaves the task open with nothing moving it: the orchestrator reads it in the turn that did it,
    // not half an hour later. Nothing for a task that is being worked on, waits for a stated reason, or has something queued, planned or asked.
    async unmoved(orchId, taskId) {
      const seen = await watch(orchId), task = seen.ledger.tasks.find(item => item.id === taskId);
      if (!task || !seen.still(task)) return null;
      const left = openSteps(task), resting = task.runnerIds.filter(id => !seen.gone.has(id));
      return `Nothing moves this task now: ${resting.length ? `none of its runners has a turn under way (${resting.slice(0, 3).map(id => id.slice(0, 8)).join(', ')} rest)` : 'no runner is on it'}, and nothing is queued, planned or asked for it.${left.length ? ` Steps still open: ${left.slice(0, 3).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''}.` : ''} Before you end this turn, send a runner on with what is left (runner_send task_id, or runner_start), put what only the user can decide before them as a card (task_upsert blocked_on user_decision: a question in your reply is not a card and leaves the task as it is), say what else it waits for (blocked_on), or close it. Left like this the board shows it stopped, and ADE tells you again in ${NEGLECT.leftMinutes} minutes.`;
    },
    // The queue runs a recheck (queue.js host.run). Returns what it did; a throw is the queue's to retry or give up on.
    async recheck(orchId, { task: taskId }) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) return {};
      const task = await find(orchId, taskId), wait = task?.blockedOn;
      if (!task || !wait || !BLOCKED_TIMED.includes(wait.kind)) return { skipped: true };
      if (await host.stopped?.(orchId)) throw fault('SPEND_LIMIT', 'A spending rule holds for this orchestrator: the recheck waits.', 409);
      if (wait.kind === 'until_time') {
        // The time came: the wait is over.
        await store.mutate(orchId, ledger => { const item = ledger.tasks.find(other => other.id === taskId); if (item?.blockedOn) { delete item.blockedOn; if (item.status === 'waiting') item.status = 'active'; item.updatedAt = now(); } });
        await store.journal(orchId, { kind: 'task_blocked', task: taskId, on: 'none', ended: 'time' });
        host.note(orchId, key(taskId), `the time the task "${quoted(task.title)}" waited for has come (${quoted(wait.what)}). ADE ended the wait and put the task back on active: go on with it now (runner_send to its runner, or runner_start) and keep its steps current.`);
        host.changed();
        return { ended: true };
      }
      const checks = wait.checks ?? 0;
      // The last check found nothing: the user decides whether to go on waiting.
      if (checks >= BLOCKED.rechecks) { await escalate(orchId, taskId, asking(wait.what, wait.who, `${checks}번 확인했지만 아직 소식이 없어요. 계속 기다릴까요?`), ESCALATION); return { escalated: true }; }
      const next = now() + (wait.everyMs ?? BLOCKED.defaultMinutes * 60_000);
      await store.mutate(orchId, ledger => { const item = ledger.tasks.find(other => other.id === taskId); if (item?.blockedOn?.kind === 'external') { item.blockedOn.checks = checks + 1; item.blockedOn.recheckAt = next; } });
      await queue.addRecheck(orchId, { task: taskId, dueAt: next, note: `${wait.who ? `${wait.who}: ` : ''}${wait.what}` });
      host.note(orchId, key(taskId), `the task "${quoted(task.title)}" has waited since ${iso(wait.since)} for ${quoted(wait.who || 'someone')}: ${quoted(wait.what)}. This is check ${checks + 1} of ${BLOCKED.rechecks}: look whether it has happened (with the tools you have: a runner to read or send, a mail or chat, a page). If it has, go on with the task and end the wait (task_upsert status active, or runner_send). If not, leave it: ADE looks again at ${iso(next)}${checks + 1 >= BLOCKED.rechecks ? ', and asks the user then' : ''}. Do not queue a reminder of your own.`);
      host.changed();
      return { check: checks + 1 };
    },
    // A recheck could not run at all (the queue gave up): the task goes to the user rather than waiting unwatched.
    async rechecked(orchId, taskId) {
      const wait = (await find(orchId, taskId))?.blockedOn;
      if (wait && BLOCKED_TIMED.includes(wait.kind)) await escalate(orchId, taskId, asking(wait.what, wait.who, 'ADE가 다시 확인하지 못했어요. 계속 기다릴까요?'), ESCALATION);
    },
    // The user answered or closed the card of a task: the wait is over, the task is active again, and the orchestrator has the answer as the user's message.
    async settled(orchId, ask) {
      let ended = false;
      await store.mutate(orchId, ledger => {
        const task = ledger.tasks.find(item => item.id === ask.taskId);
        if (task?.blockedOn && BLOCKED_USER.includes(task.blockedOn.kind)) { delete task.blockedOn; if (task.status === 'waiting') task.status = 'active'; task.updatedAt = now(); ended = true; }
      });
      if (!ended) return;
      await store.journal(orchId, { kind: 'task_blocked', task: ask.taskId, on: 'none', ended: ask.state === 'answered' ? 'answered' : 'closed' });
      host.changed();
    },
    // Now and then: a task that waits with no reason (and nothing queued for it) for NEGLECT.hours is marked, and its orchestrator is told once.
    async sweep() {
      for (const entry of await store.list()) {
        if (entry.archivedAt) continue;
        const { ledger, queued, sends, gone, planned, quietSince, nobody, left: leftBy } = await watch(entry.id);
        const late = ledger.tasks.filter(task => task.status === 'waiting' && !task.blockedOn && !task.neglectedAt && now() - task.updatedAt >= NEGLECT.hours * 3_600_000 && !queued.has(task.id) && !task.runnerIds.some(id => sends.has(id)) && !planned(task));
        for (const task of late) {
          await store.mutate(entry.id, draft => { const item = draft.tasks.find(other => other.id === task.id); if (item?.status === 'waiting' && !item.blockedOn) item.neglectedAt = now(); });
          host.note(entry.id, key(task.id), `the task "${quoted(task.title)}" has been on waiting for ${Math.round((now() - task.updatedAt) / 3_600_000)} hours with no reason, and nothing is queued for it: the board shows it as neglected. Decide now: go on with it (runner_send or runner_start), say what it waits for (task_upsert blocked_on), or close it.`);
        }
        // An open task nobody works on is shown waiting with no reason: the wait check above never saw it, as it is not on waiting. Nobody works on it when
        // none of its runners has a turn under way or asks the user, whether they were retired, put on other work, or rest (live and idle, or parked) after a
        // turn that left steps open. Seen: runners whose turns ended while ADE restarted stayed live and idle, and their tasks stood open with a step in progress
        // for good, because this check only counted retired runners. After NEGLECT.idleMinutes of quiet (the task's last change or its runners' last turn) the
        // orchestrator is told once; when nothing moves for STUCK.minutes more, the user is asked. A change to the task clears the mark (ledger.js upsert), and so does any move after it (a turn, an answer).
        // A task its orchestrator itself left that way (it ended a turn after the task went quiet: watch) is told after NEGLECT.leftMinutes instead: no notice
        // is on its way that would move it, and the board already shows it stopped.
        const idleMs = NEGLECT.idleMinutes * 60_000, leftMs = NEGLECT.leftMinutes * 60_000;
        // A stop nobody dealt with: an error wait, or a runner's failed or blocked report that left its task with no reason to wait (several runners on it, or it
        // is not its runner's own task). The orchestrator was told when it happened; after STUCK.minutes the user is asked, once for each report, and not for one the task has moved on from (its wait ended, a step changed: updatedAt is later).
        const stuckMs = STUCK.minutes * 60_000;
        let asked = 0;
        for (const task of ledger.tasks.filter(item => item.status === 'active' || item.status === 'waiting')) {
          const wait = task.blockedOn;
          if (wait?.kind === 'error' && now() - wait.since >= stuckMs) { await escalate(entry.id, task.id, asking(wait.what, wait.who, '러너가 멈췄는데 아직 처리되지 않았어요. 어떻게 할까요?'), RETRY); asked++; continue; }
          if (wait) continue;
          const stopped = ledger.runners.filter(runner => task.runnerIds.includes(runner.id) && (runner.report?.status === 'failed' || runner.report?.status === 'blocked') && now() - runner.report.at >= stuckMs && runner.report.at > (task.stuckAskedAt ?? 0) && runner.report.at + 5000 >= task.updatedAt).sort((a, b) => b.report.at - a.report.at)[0];
          if (stopped) { await escalate(entry.id, task.id, `${clip(stopped.report.summary, 200)}: 러너가 ${stopped.report.status === 'failed' ? '실패했다고' : '멈췄다고'} 알렸는데 아직 처리되지 않았어요. 어떻게 할까요?`, RETRY, stopped.report.at); asked++; continue; }
          // An open task nobody works on, that its orchestrator was told about and left as it was (above): the user is asked, once for each time it was told.
          // It does not stay open in silence.
          if (nobody(task) && task.neglectedAt && now() - task.neglectedAt >= stuckMs && quietSince(task) < task.neglectedAt && (task.stuckAskedAt ?? 0) < task.neglectedAt) {
            const left = openSteps(task).length;
            await escalate(entry.id, task.id, `${quoted(task.title)}: ${left ? `할 단계 ${left}개가 남았는데 ` : ''}일하는 러너 없이 멈춰 있어요. 어떻게 할까요?`, RESUME, task.neglectedAt); asked++;
          }
        }
        // After the stops above, from the ledger as they left it: a task they put before the user is not told about as well.
        const idle = (await store.ledger(entry.id)).tasks.filter(task => nobody(task) && (!task.neglectedAt || quietSince(task) >= task.neglectedAt) && now() - quietSince(task) >= (leftBy(task) ? leftMs : idleMs));
        for (const task of idle) {
          await store.mutate(entry.id, draft => { const item = draft.tasks.find(other => other.id === task.id); if (item?.status === 'active') item.neglectedAt = now(); });
          const resting = task.runnerIds.filter(id => !gone.has(id)), left = openSteps(task), minutes = Math.round((now() - quietSince(task)) / 60_000);
          host.note(entry.id, key(task.id), resting.length
            ? `the task "${quoted(task.title)}" has been open for ${minutes} minutes and none of its runners works on it (${resting.map(id => id.slice(0, 8)).join(', ')} rest: a turn can end without a task_done, or its end was missed when ADE restarted), and nothing is queued for it.${left.length ? ` Steps still open: ${left.slice(0, 3).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''}.` : ' All its steps are marked, but it is still open.'} Decide now: send a runner on with what is left (runner_send task_id, after runner_read if you are unsure what it did), close it (task_upsert status done or cancelled, with a summary), or say what it waits for (task_upsert blocked_on). If nothing changes, the user is asked in ${STUCK.minutes} minutes.`
            : `the task "${quoted(task.title)}" has been open for ${minutes} minutes with no runner on it, and nothing is queued for it: the board shows it waiting with no reason. Decide now: close it (task_upsert status done or cancelled, with a summary saying where its work went) or put a runner on it (runner_send task_id or runner_start).`);
        }
        if (late.length || idle.length || asked) host.changed();
      }
    }
  };
}
