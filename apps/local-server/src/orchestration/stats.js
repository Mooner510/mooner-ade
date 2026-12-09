// What the context work costs and saves, read from what ADE already writes (docs/plan/ORCH_CONTEXT_PACK_20261208.md 9 and 10.2): the journal (`session_start`, `first_request`,
// `choice`, `closeout`, `amend`, `amend_read`, `steer`, `orch_swap`, `orch_primer`), each topic's `stats.jsonl`, and the runners' records. Counts and ids only, never text. The board shows
// it (the "효율" block and a chip), `overview` carries it only when a signal is up, and the window can export it as JSON. Pure: runners.js reads the records and hands them over.
// Not collected, and said so: the cost of the same work continued in the old way (the counterfactual of 9's first row; the comparison measurement of 10.1 gives it) and merges
// (they happen through the agent bus's merge tools, outside this module).
const HOUR = 3_600_000, DAY = 86_400_000;
export const SIGNALS = {
  coldMisses: 2, // first requests that read 0% although a runner of the same agent and model had warmed the shared prefix within the hour before (a cold first request, with nothing warm, is no fault)
  warmMs: HOUR, // how long a written prefix stays readable (the 1-hour cache)
  steersPerDay: 3, // a steer that breaks into a turn: the mailbox should make them rare
  revisionsPerHour: 4, // the understanding of a topic was rewritten this often: every rewrite makes the next session's start miss the shared prefix (9, row 7)
  userEdits: 2 // the user changed or reverted the understanding of one topic this often: it was wrong in their eyes (9, row 8)
};

// A first request that read nothing although the same prefix was warm: another runner of the same agent and model had started before it and was still working (or had ended) within the hour.
// Not known from the records, so not told apart: a first message that switches on the Artifact tools puts them in front of the tool list and misses the prefix on its own.
const warmMiss = (runner, runners) => runner.first && runner.first.hit < 0.02 && runners.some(other => other !== runner && other.agent === runner.agent && (other.model ?? null) === (runner.model ?? null)
  && other.startedAt < runner.startedAt && Math.max(other.lastTurnAt ?? 0, other.first?.at ?? 0) >= runner.startedAt - SIGNALS.warmMs);
const mean = list => list.length ? list.reduce((sum, item) => sum + item, 0) / list.length : null;
const round = (value, places = 3) => value === null || value === undefined ? null : Math.round(value * 10 ** places) / 10 ** places;

// The first request of a session, from its own record: what it read from the cache and what it had to write, the share a new session starts with.
// `after`: the index of the event the session began at (a divider); only messages after it count.
export function firstRequest(events, after = -1) {
  for (let at = after + 1; at < events.length; at++) {
    const event = events[at];
    if (event?.kind !== 'message' || event.role === 'user' || event.parentToolUseId || !event.usage) continue;
    const input = Number(event.usage.input) || 0, read = Number(event.usage.cacheRead) || 0, write = Number(event.usage.cacheCreate) || 0, all = input + read + write;
    return all ? { input, read, write, hit: round(read / all) } : null;
  }
  return null;
}

// journal: the last lines of the journal; runners: the ledger's; topics: [{ id, title, version, ...stats lines: lines }]; now; mode: the app-wide contextMode
export function efficiencyOf({ journal = [], runners = [], topics = [], now = Date.now(), mode = 'auto' }) {
  const kind = name => journal.filter(line => line.kind === name);
  const firsts = kind('first_request'), packed = kind('session_start'), choices = kind('choice'), reads = kind('amend_read'), steers = kind('steer'), swaps = kind('orch_swap'), primers = kind('orch_primer'), swapStarts = kind('orch_first_request'), gates = kind('start_gate');
  const total = runners.reduce((sum, runner) => { const t = runner.tokens; if (!t) return sum; sum.read += Number(t.cacheRead) || 0; sum.all += (Number(t.input) || 0) + (Number(t.cacheRead) || 0) + (Number(t.cacheCreate) || 0); return sum; }, { read: 0, all: 0 });
  const fresh = firsts.filter(line => line.pack), hits = fresh.map(line => line.hit).filter(Number.isFinite);
  const byTopic = new Map(topics.map(topic => [topic.id, topic]));
  const viaOf = way => reads.filter(line => line.via === way).length;
  const out = {
    at: now, mode,
    sessions: { sessionHit: total.all ? round(total.read / total.all) : null, packed: packed.length, started: runners.length, firstRequests: firsts.length, startHit: round(mean(hits)), startHitMin: hits.length ? round(Math.min(...hits)) : null, startWrite: round(mean(fresh.map(line => line.write)), 0),
      startInstructions: packed.filter(line => line.where === 'instructions').length, startMessage: packed.filter(line => line.where === 'message').length },
    gate: { waits: gates.length, avoided: gates.filter(line => line.avoided).length, timeouts: gates.filter(line => line.role === 'timeout').length, waitMs: round(mean(gates.map(line => line.waitedMs).filter(Number.isFinite)), 0), maxWaitMs: gates.length ? Math.max(...gates.map(line => Number(line.waitedMs) || 0)) : null },
    choices: { continued: choices.filter(line => line.chose === 'continue').length, fresh: choices.filter(line => line.chose === 'fresh').length, againstAdvice: choices.filter(line => line.chose === 'continue' && line.advice === 'fresh').length },
    mail: { amended: kind('amend').length, read: reads.length, viaStep: viaOf('task_step'), viaTurn: viaOf('turn'), viaSteer: viaOf('steer'), viaStop: viaOf('stop'), steers: steers.length, waitMs: round(mean(reads.map(line => line.waitedMs).filter(Number.isFinite)), 0) },
    closeouts: { total: kind('closeout').length, none: kind('closeout').filter(line => line.none).length, auto: kind('closeout').filter(line => line.auto).length, withDetail: kind('closeout').filter(line => line.detail).length },
    orchestrator: { swaps: swaps.length, bySize: swaps.filter(line => line.why === 'size').length, byIdle: swaps.filter(line => line.why === 'idle').length, primerChars: round(mean(primers.map(line => line.chars)), 0), startHit: round(mean(swapStarts.map(line => line.hit).filter(Number.isFinite))) },
    topics: topics.map(topic => {
      const mine = runners.filter(runner => runner.topicId === topic.id), lines = topic.lines ?? [], hitsOf = mine.map(runner => runner.first?.hit).filter(Number.isFinite);
      const count = name => lines.filter(line => line.kind === name).length;
      return { id: topic.id, title: topic.title, version: topic.version, runners: mine.length, costUsd: round(mine.reduce((sum, runner) => sum + (runner.costUsd ?? 0), 0), 4), turns: mine.reduce((sum, runner) => sum + (runner.turns ?? 0), 0), startHit: round(mean(hitsOf)),
        folds: count('fold'), unchanged: count('pack_unchanged'), edits: count('edit'), reverts: count('revert'), closeouts: count('closeout'), lookups: count('detail_lookup'), emptyLookups: lines.filter(line => line.kind === 'detail_lookup' && !line.hits).length };
    }),
    signals: []
  };
  const signal = (id, text, topic) => out.signals.push({ id, level: 'warn', text, ...(topic && { topic }) });
  const cold = runners.filter(runner => warmMiss(runner, runners));
  if (cold.length >= SIGNALS.coldMisses)
    signal('start_cache', `${cold.length} new sessions read nothing from the cache on their first request although a session of the same agent and model had warmed the shared prefix within the hour: something in front of the instructions differs (the tools or the instructions' start).`);
  const lately = steers.filter(line => now - line.at < DAY).length;
  if (lately > SIGNALS.steersPerDay) signal('steer', `${lately} messages broke into a running turn in the last day (over ${SIGNALS.steersPerDay}): the mailbox is meant to make that rare.`);
  for (const topic of out.topics) {
    const recent = (byTopic.get(topic.id)?.lines ?? []).filter(line => ['fold', 'edit', 'revert'].includes(line.kind) && line.changed !== false && now - line.at < HOUR).length;
    if (recent > SIGNALS.revisionsPerHour) signal('revisions', `The understanding of "${topic.title}" was rewritten ${recent} times in the last hour (over ${SIGNALS.revisionsPerHour}): every rewrite makes the next session's start miss the shared prefix.`, topic.id);
    if (topic.edits + topic.reverts >= SIGNALS.userEdits && (byTopic.get(topic.id)?.lines ?? []).some(line => ['edit', 'revert'].includes(line.kind) && line.by !== 'orchestrator' && line.by !== 'ade')) signal('user_edits', `The user changed or reverted the understanding of "${topic.title}" ${topic.edits + topic.reverts} times: it was wrong in their eyes. Check it before the next session starts from it.`, topic.id);
  }
  return out;
}
