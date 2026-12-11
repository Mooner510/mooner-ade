// The schedule engine (docs/SCHEDULER.md): runs Commands when their schedules say so.
// One timer, set to the next time any schedule fires and never more than a minute away (a clock change or a sleep is noticed within a minute).
// On each wake every schedule runs the times that came since the last one it handled:
//   a time within GRACE_MS is on time and runs;
//   older ones were missed (the app was off, the Mac slept) and follow the schedule's `missed` policy:
//     skip  none of them runs (one skipped run notes how many),
//     once  one run stands for all of them,
//     all   each runs, one after the other, as the Command's rules allow (a backlog, at most MAX_BACKLOG).
// A time that comes while a one-at-a-time Command still runs waits for that run to end (one such time at most; another is skipped).
// Before a run the limits are checked (limits.js): the total used up ends the schedule; a full window skips (noted once per window).
// A service schedule turns the service on (a new instance, as the Command's duplicate rule allows) or turns every instance off.
import { randomUUID } from 'node:crypto';
import { describeCron, nextRun } from './cron.js';
import { checkLimits, counts, memoryMs } from './limits.js';

export const GRACE_MS = 90_000;
const MAX_WAIT_MS = 60_000, MAX_BACKLOG = 100, MAX_DUE = 1000;

export function createEngine({ store, executor, host = {}, now = Date.now, newId = randomUUID, setTimer = setTimeout, clearTimer = clearTimeout, maxWaitMs = MAX_WAIT_MS }) {
  let timer = null, running = Promise.resolve(), stopped = true;
  const changed = schedule => host.changed?.({ commandId: schedule.commandId, scheduleId: schedule.id });

  async function end(schedule, reason) {
    await store.setScheduleState(schedule.id, { ended: { at: now(), reason } });
    const command = await store.get(schedule.commandId);
    host.notify?.({ title: `${command?.name ?? 'Command'} 스케줄이 끝났습니다`, body: reason, commandId: schedule.commandId, scheduleId: schedule.id, status: 'schedule-ended' });
    changed(schedule);
  }
  // What stays of a schedule's recent runs: those still going and those its windows can still see.
  const prune = (schedule, fires) => { const keep = now() - memoryMs(schedule.limits); return fires.filter(item => item.status === 'running' || (schedule.limits.windows.length && item.at >= keep)).slice(-5000); };

  // One run of a schedule, now. Returns false when it may not run now (its Command is busy, for a backlog to wait).
  async function fire(schedule, { backlog = false } = {}) {
    const state = await store.scheduleState(schedule.id), at = now();
    const check = checkLimits(schedule.limits, state, at, schedule.zone);
    if (!check.ok && check.ended) { await end(schedule, check.reason); return true; }
    const command = await store.get(schedule.commandId);
    if (!command) return true;
    if (!check.ok) {
      // Once per full window: every minute of a full day would otherwise be a skipped run.
      if (state.noted !== check.until) {
        await store.setScheduleState(schedule.id, { noted: check.until });
        await store.record(command.id, { id: newId(), commandId: command.id, kind: command.kind, trigger: 'schedule', scheduleId: schedule.id, startedAt: at, endedAt: at, status: 'skipped', reason: check.reason, limited: true });
        changed(schedule);
      }
      return true;
    }
    if (backlog && command.kind !== 'service' && await executor.blocked(command.id)) return false;
    // A one-at-a-time Command still running: this time waits for it to end (one at most; a second one is skipped as before).
    if (!backlog && command.kind !== 'service' && !command.once?.concurrent && executor.isRunning?.(command.id) && !state.backlog) {
      await store.setScheduleState(schedule.id, { backlog: 1 });
      changed(schedule);
      return true;
    }
    let run;
    if (command.kind === 'service' && schedule.action === 'off') {
      const { stopped: count } = await executor.stop(command.id, undefined, { why: 'schedule' });
      run = await store.record(command.id, { id: newId(), commandId: command.id, kind: command.kind, trigger: 'schedule', scheduleId: schedule.id, action: 'off', startedAt: at, endedAt: now(), status: 'done', note: count ? `${count}개를 껐습니다.` : '켜져 있는 것이 없었습니다.' });
      host.changed?.({ commandId: command.id, run });
    } else {
      try { run = await executor.start(command.id, { trigger: 'schedule', scheduleId: schedule.id }); }
      catch (error) {
        run = await store.record(command.id, { id: newId(), commandId: command.id, kind: command.kind, trigger: 'schedule', scheduleId: schedule.id, startedAt: at, endedAt: now(), status: 'failed', error: String(error?.message ?? error).slice(0, 300) });
        host.changed?.({ commandId: command.id, run });
      }
    }
    const latest = await store.scheduleState(schedule.id);
    const fires = prune(schedule, [...latest.fires.filter(item => item.runId !== run.id), { at: run.startedAt, runId: run.id, status: run.status }]);
    // A run that ended at once (skipped, an "off") is counted here; one still going is counted when it ends (onEnd).
    const used = latest.used + (run.status !== 'running' && counts(schedule.limits, run.status) ? 1 : 0);
    await store.setScheduleState(schedule.id, { fires, used, lastRun: { id: run.id, at: run.startedAt, status: run.status } });
    if (schedule.limits.total && used >= schedule.limits.total && !fires.some(item => item.status === 'running')) await end(schedule, `총 ${schedule.limits.total}회를 모두 실행했습니다.`);
    changed(schedule);
    return true;
  }

  async function drain(schedule) {
    let state = await store.scheduleState(schedule.id);
    while (state.backlog > 0 && !state.ended && !stopped) {
      if (!await fire(schedule, { backlog: true })) return;
      state = await store.scheduleState(schedule.id);
      await store.setScheduleState(schedule.id, { backlog: Math.max(0, state.backlog - 1) });
      state = await store.scheduleState(schedule.id);
    }
  }

  async function handle(schedule) {
    const state = await store.scheduleState(schedule.id), at = now();
    if (!schedule.enabled || state.ended) return;
    const from = Math.max(state.last || schedule.updatedAt, schedule.start === null ? 0 : schedule.start - 1);
    const due = [];
    for (let next = nextRun(schedule.cron, from, schedule.zone); next !== null && next <= at && due.length < MAX_DUE; next = nextRun(schedule.cron, next, schedule.zone)) {
      if (schedule.end !== null && next >= schedule.end) break;
      due.push(next);
    }
    if (due.length) {
      await store.setScheduleState(schedule.id, { last: due.at(-1) });
      const onTime = due.filter(item => item >= at - GRACE_MS), missed = due.length - onTime.length;
      if (schedule.missed === 'all') {
        await store.setScheduleState(schedule.id, { backlog: Math.min(MAX_BACKLOG, state.backlog + due.length) });
      } else {
        if (missed && schedule.missed === 'skip') {
          const command = await store.get(schedule.commandId);
          if (command) {
            await store.record(command.id, { id: newId(), commandId: command.id, kind: command.kind, trigger: 'schedule', scheduleId: schedule.id, startedAt: at, endedAt: at, status: 'skipped', reason: `앱이 꺼져 있거나 잠자기 중이라 놓친 ${missed}회를 건너뛰었습니다.`, missed });
            changed(schedule);
          }
        }
        const times = onTime.length ? onTime.length : missed && schedule.missed === 'once' ? 1 : 0;
        for (let i = 0; i < times; i++) await fire(schedule);
      }
    }
    await drain(schedule);
    if (schedule.end !== null && at >= schedule.end && !(await store.scheduleState(schedule.id)).ended) await end(schedule, '종료 일시가 지났습니다.');
  }

  async function wakeAt() {
    let soonest = now() + maxWaitMs;
    for (const schedule of await store.schedules()) {
      const state = await store.scheduleState(schedule.id);
      if (!schedule.enabled || state.ended) continue;
      const from = Math.max(state.last || schedule.updatedAt, schedule.start === null ? 0 : schedule.start - 1);
      const next = nextRun(schedule.cron, from, schedule.zone);
      if (next !== null) soonest = Math.min(soonest, next);
      if (schedule.end !== null) soonest = Math.min(soonest, Math.max(schedule.end, now()));
    }
    return soonest;
  }
  function plan(at) {
    if (stopped) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; void tick(); }, Math.max(0, at - now()) + 50);
    timer.unref?.();
  }
  // Every schedule in turn; one tick at a time.
  function tick() {
    running = running.then(async () => {
      if (stopped) return;
      for (const schedule of await store.schedules()) {
        try { await handle(schedule); } catch (error) { host.log?.(`schedule ${schedule.id}: ${error.message}`); }
      }
      plan(await wakeAt());
    });
    return running;
  }

  // A run of a schedule ended: it is counted when its result is one the schedule deducts, and a backlog moves on.
  executor.onEnd?.((command, run) => {
    if (stopped) return;
    // A run from a button or a workflow ended: a schedule time that waited for it goes now.
    if (!run.scheduleId) {
      running = running.then(async () => { for (const schedule of await store.schedules(command.id)) if ((await store.scheduleState(schedule.id)).backlog > 0) await drain(schedule); }).catch(() => {});
      return;
    }
    running = running.then(async () => {
      const schedule = await store.schedule(run.scheduleId);
      if (!schedule) return;
      const state = await store.scheduleState(schedule.id), item = state.fires.find(fire => fire.runId === run.id);
      if (item && item.status === 'running') {
        const fires = prune(schedule, state.fires.map(fire => fire.runId === run.id ? { ...fire, status: run.status } : fire));
        const used = state.used + (counts(schedule.limits, run.status) ? 1 : 0);
        await store.setScheduleState(schedule.id, { fires, used, lastRun: { id: run.id, at: run.startedAt, status: run.status } });
        if (schedule.limits.total && used >= schedule.limits.total && !state.ended) await end(schedule, `총 ${schedule.limits.total}회를 모두 실행했습니다.`);
        else changed(schedule);
      }
      await drain(schedule);
    }).catch(() => {});
  });

  return {
    start() { if (!stopped) return running; stopped = false; return tick(); },
    stop() { stopped = true; if (timer) clearTimer(timer); timer = null; return running; },
    // Schedules changed: look again now.
    reload: () => tick(),
    tick,
    // What the window shows for each schedule: the next time, how many counted, why it ended, what waits.
    async status(commandId) {
      const out = {};
      for (const schedule of await store.schedules(commandId)) {
        const state = await store.scheduleState(schedule.id);
        const from = Math.max(state.last || schedule.updatedAt, schedule.start === null ? 0 : schedule.start - 1, now());
        let next = schedule.enabled && !state.ended ? nextRun(schedule.cron, from, schedule.zone) : null, limited = null;
        // A full window moves the next time to the first one after it frees (a used-up total has none): the cron's own next time would not run.
        for (let tries = 0; next !== null && tries < 5; tries++) {
          const check = checkLimits(schedule.limits, state, next, schedule.zone);
          if (check.ok) break;
          limited = check.reason;
          next = check.ended || !check.until ? null : nextRun(schedule.cron, check.until - 1, schedule.zone);
        }
        if (next !== null && schedule.end !== null && next >= schedule.end) next = null;
        let text = ''; try { text = describeCron(schedule.cron); } catch { /* checked when saved */ }
        out[schedule.id] = { next, text, used: state.used, ended: state.ended, limited, backlog: state.backlog, lastRun: state.lastRun ?? null };
      }
      return out;
    }
  };
}
