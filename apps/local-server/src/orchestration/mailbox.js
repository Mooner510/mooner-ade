// The mailbox (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.4): what an orchestrator tells a runner that is working, kept until the runner reaches a place where it can
// read it, instead of being folded into its running turn (`steer`), which made runners drop what they were doing (measured by the user, seen in runners.js deliver).
// A runner reads its mail in three places:
//   1. the result of task_step (it calls that between steps, so it already pauses there),
//   2. the first message of its next turn (ADE sends it when the turn ends),
//   3. after MAIL.delayMs unread, ADE folds it into the turn like before, but framed as an amendment ("this does not cancel what you were doing").
// `stops` is the one impact that goes in at once: the orchestrator wants the runner to stop something.
// Mail lives in the orchestrator's ledger (`ledger.mail`), so a restart keeps it; the timers are armed again by `rearm`.
//   host: what the runners module lends this one
//     steer(orchId, runnerId, text) -> true when the text was folded into a running turn, false when the runner does not work (the mail then waits for the turn's end)
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';

export const MAIL = { delayMs: 180_000, keep: 60, users: 3, userChars: 400 };
export const IMPACT = ['adds', 'changes', 'stops'];
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };

export const impactOf = value => {
  if (!IMPACT.includes(value)) throw fault('INVALID_INPUT', `"impact" must be one of ${IMPACT.join(', ')}: adds (more work for what it does), changes (a different direction), stops (stop something).`);
  return value;
};

// The text a runner reads. `late`: how long the mail waited before ADE folded it into the turn.
export function frame(items, { late = 0 } = {}) {
  const stops = items.some(item => item.impact === 'stops');
  const head = late ? `Amendment from your orchestrator. ADE held it for ${Math.max(1, Math.round(late / 60_000))} minutes so it would not break into your work and sends it now so it is not lost.`
    : 'Amendment from your orchestrator. ADE held it until you reached a place to read it, so it would not break into your work.';
  const how = stops ? 'It asks you to stop something. Finish the edit you are in so no file is left half changed, do not start anything new on what it names, and say what is done and what is not (task_done: blocked or done).'
    : 'It does not cancel what you were doing. Say in one line how it changes your remaining steps (task_step add, or skip what no longer applies), then go on with the work.';
  return [head, how, ...items.map(item => `- (${item.impact}) ${item.text}`)].join('\n');
}

export function createMailbox({ store, host, now = Date.now, newId = randomUUID, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const timers = new Map(); // item id -> { timer, orchId }
  const mine = (ledger, runnerId) => (ledger.mail ?? []).filter(item => item.runner === runnerId && item.state === 'unread');
  const disarm = id => { const held = timers.get(id); if (held) { clearTimer(held.timer); timers.delete(id); } };
  function arm(orchId, item, after = MAIL.delayMs) {
    disarm(item.id);
    const timer = setTimer(() => { timers.delete(item.id); void late(orchId, item.runner).catch(() => {}); }, Math.max(0, after));
    timer.unref?.(); timers.set(item.id, { timer, orchId });
  }
  // The delay is over: what is still unread goes into the running turn, framed as an amendment. A runner that no longer works keeps its mail for the turn's end.
  async function late(orchId, runnerId) {
    const items = mine(await store.ledger(orchId), runnerId);
    if (!items.length) return;
    const waited = now() - Math.min(...items.map(item => item.at));
    if (!await host.steer(orchId, runnerId, frame(items, { late: waited }))) return;
    await read(orchId, items.map(item => item.id), 'steer');
  }
  // Marks mail read, by whichever path took it ('task_step' | 'turn' | 'steer' | 'stop'); the journal keeps how long it waited and how it was read.
  async function read(orchId, ids, via) {
    const at = now(), taken = await store.mutate(orchId, ledger => {
      const out = [];
      for (const item of ledger.mail ?? []) if (ids.includes(item.id) && item.state === 'unread') { item.state = 'read'; item.readAt = at; item.via = via; out.push({ ...item }); }
      const done = (ledger.mail ?? []).filter(item => item.state === 'read');
      if (done.length > MAIL.keep) { const drop = new Set(done.sort((a, b) => a.readAt - b.readAt).slice(0, done.length - MAIL.keep).map(item => item.id)); ledger.mail = ledger.mail.filter(item => !drop.has(item.id)); }
      return out;
    });
    for (const item of taken) {
      disarm(item.id);
      await store.journal(orchId, { kind: 'amend_read', runner: item.runner, mail: item.id, impact: item.impact, via, waitedMs: at - item.at });
    }
    // What went into the running turn went in at once: one break-in, however many items it carried.
    if (taken.length && (via === 'steer' || via === 'stop')) await store.journal(orchId, { kind: 'steer', runner: taken[0].runner, why: via === 'stop' ? 'amend-stop' : 'amend-late', ...(taken.length > 1 && { items: taken.length }) });
    return taken;
  }
  const api = {
    // A new item. `users`: the user's latest words as the orchestrator's chat records them (ADE's own record, so a runner can see what they asked for).
    async put(orchId, runner, { text, impact, users = [], task }) {
      const item = { id: newId(), runner: runner.id, text, impact: impactOf(impact), at: now(), state: 'unread', users: users.slice(0, MAIL.users).map(line => flat(line?.text ?? line, MAIL.userChars)), ...(task && { task }) };
      await store.mutate(orchId, ledger => { (ledger.mail ??= []).push(item); });
      await store.journal(orchId, { kind: 'amend', runner: runner.id, mail: item.id, impact: item.impact, ...(task && { task }) });
      if (item.impact !== 'stops') arm(orchId, item);
      return item;
    },
    async unread(orchId, runnerId) { return mine(await store.ledger(orchId), runnerId); },
    // Everything unread for a runner, marked read (via: 'task_step' | 'turn' | 'steer').
    async take(orchId, runnerId, via) {
      const ids = mine(await store.ledger(orchId), runnerId).map(item => item.id);
      return ids.length ? read(orchId, ids, via) : [];
    },
    read,
    // What task_step adds to its result: the amendments the runner has not read, and what to do with them.
    async forStep(orchId, runnerId) {
      const items = await api.take(orchId, runnerId, 'task_step');
      if (!items.length) return null;
      const users = [...new Set(items.flatMap(item => item.users))].slice(-MAIL.users);
      return { amendments: items.map(item => ({ impact: item.impact, text: item.text })), ...(users.length && { userWords: users }),
        note: items.some(item => item.impact === 'stops')
          ? 'Your orchestrator asks you to stop something (above). Finish the edit you are in so no file is left half changed, do not start anything new on it, and say what is done and what is not (task_done: blocked or done).'
          : 'Your orchestrator sent this while you worked; ADE held it for this step. It does not cancel what you were doing: say in one line how it changes your remaining steps (task_step add, or skip what no longer applies), then go on.' };
    },
    // How many amendments wait for each runner (overview).
    async counts(orchId) { const out = new Map(); for (const item of (await store.ledger(orchId)).mail ?? []) if (item.state === 'unread') out.set(item.runner, (out.get(item.runner) ?? 0) + 1); return out; },
    // After a start of the server: the delay of what is still unread runs again from where it was.
    async rearm(orchId) {
      for (const item of (await store.ledger(orchId)).mail ?? []) if (item.state === 'unread' && item.impact !== 'stops') arm(orchId, item, MAIL.delayMs - (now() - item.at));
    },
    drop(orchId) { for (const [id, held] of [...timers]) if (held.orchId === orchId) disarm(id); }
  };
  return api;
}
