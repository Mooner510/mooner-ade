// What the context work costs and saves, read from what ADE already writes (docs/plan/ORCH_CONTEXT_PACK_20261208.md 9 and 10.2): the journal (`session_start`, `first_request`,
// `choice`, `closeout`, `amend`, `amend_read`, `steer`, `orch_swap`, `orch_primer`), each topic's `stats.jsonl`, and the runners' records. Counts and ids only, never text. The board shows
// it (the "효율" block and a chip), `overview` carries it only when a signal is up, and the window can export it as JSON. Pure: runners.js reads the records and hands them over.
// Also estimated here: the cost against one continued session (`baselineOf`), same-file overlap and reopened files from the closeout lines (`reworkOf`). Merge results themselves happen
// through the agent bus's merge tools outside ADE: `merge` journal lines are counted if something writes them, none does today, so the overlap share stands in.
import { createHash } from 'node:crypto';
import { claudeRequestCost } from '../claude-live-cost.js';
const HOUR = 3_600_000, DAY = 86_400_000;
export const SIGNALS = {
  coldMisses: 2, // first requests in the last day that read 0% although a runner of the same agent, model and prefix had warmed it within the hour before (a cold first request, with nothing warm, is no fault)
  warmMs: HOUR, // how long a written prefix stays readable (the 1-hour cache)
  steersPerDay: 3, // break-ins in the last day that did not go through the mailbox (a notice into the orchestrator's turn, a message to a runner where the context rules are off); the mailbox's own late amendments are by design and only counted
  revisionsPerHour: 4, // the understanding of a topic was rewritten this often: every rewrite makes the next session's start miss the shared prefix (9, row 7)
  userEdits: 2 // the user changed or reverted the understanding of one topic this often: it was wrong in their eyes (9, row 8)
};

Object.assign(SIGNALS, {
  costRatio: 1.15, costRatioTopics: 3, // 9 row 1: the new way costs more than 1.15x the continued-session baseline, for this many topics in a row
  mergeConflict: 0.2, mergeSamples: 5 // 9 row 6: runners whose files another runner of the topic was changing at the same time (a proxy for merge conflicts)
});
const ALIAS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' }; // a model named by its short alias is priced as the newest of its family
const CACHE_LIFE = 5 * 60_000; // the shortest cache life; a gap longer than this cools the continued session in the baseline

// A first request that read nothing although the same prefix was warm: another runner of the same agent and model, with the same prefix (`first.prefix`: its tool list, which
// the Artifact tools and every app update that changes the runner tools move), had started before it and was still working (or had ended) within the hour. Only runners that
// started within the last day count, so the warning goes away by itself. A runner without a recorded prefix (recorded before it was) is not judged, and does not warm another:
// the first runner after an update or the first with Artifact tools has nothing to read, which is no fault (seen: all 6 of the first warnings were such first sessions).
const warmMiss = (runner, runners, now) => runner.first?.prefix && runner.first.hit < 0.02 && (runner.startedAt ?? 0) >= now - DAY
  && runners.some(other => other !== runner && other.agent === runner.agent && (other.model ?? null) === (runner.model ?? null) && other.first?.prefix === runner.first.prefix
    && other.startedAt < runner.startedAt && Math.max(other.lastTurnAt ?? 0, other.first?.at ?? 0) >= runner.startedAt - SIGNALS.warmMs);
// The prefix a session starts from, from the tool list its CLI reported (the `session` event) and the definitions of the runner tools ADE serves: a short hash, and whether
// the Artifact tools were on. The MCP servers a session starts with count, ADE's own and the ones the user set up in ADE: one more of them (or new tools of one) made
// runners of the same hash start from nothing (2026-12-11/12, the scheduler's and a plugin's). Left out are the ones that connect late and are searched for, Claude Code's
// plugins and the claude.ai connectors: whether they were there did not change what a runner read from the cache.
const LATE = /^mcp__(?:plugin_|claude_ai_)/;
export function prefixOf(events, definitions = '') {
  const tools = events.find(event => event?.kind === 'session' && Array.isArray(event.tools))?.tools;
  if (!tools) return null;
  const artifact = tools.some(name => String(name).startsWith('mcp__claude-artifacts__'));
  const core = tools.filter(name => !LATE.test(String(name)));
  return { prefix: createHash('sha1').update(JSON.stringify([core, artifact, definitions])).digest('hex').slice(0, 10), artifact };
}
// Messages that broke into a running turn, one per break-in: the mailbox writes a line for each item it folded in at once (journals written before it wrote one line),
// so lines of the same runner and kind within a second are one. `framed`: the mailbox's own (an amendment held 3 minutes, or one that stops something), by design.
const FRAMED = new Set(['amend-late', 'amend-stop']);
export function breakIns(steers) {
  const out = [];
  for (const line of [...steers].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    const last = out.findLast(item => item.runner === line.runner && item.why === line.why);
    if (last && Math.abs((line.at ?? 0) - (last.at ?? 0)) < 1000) continue;
    out.push(line);
  }
  return { all: out.length, framed: out.filter(line => FRAMED.has(line.why)).length, unframed: out.filter(line => !FRAMED.has(line.why)) };
}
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

// The counterfactual of 9's first row: what a topic's runners cost, and what the same work would have cost as ONE session continued through them (an estimate, not a measurement).
// Assumptions (the design fixes no formula): runners of a topic are taken in start order; the continued session would not pay each later runner's first request (what that request
// actually cost is taken off), and instead would carry everything the earlier runners added (cache writes beyond their first request, plus output) as a cache read on every request of
// the later one; the number of requests is the runner's cache-read tokens over its average context, never fewer than its turns; if the gap since the earlier runner's last turn is over
// the cache life, the carried context is rewritten once instead of read once. Prices come from the runner's model (claude-live-cost.js); a runner without a priced model, tokens or
// first request is left out of both sides. Fewer than two such runners: no ratio.
export function baselineOf(runners) {
  let carry = 0, actual = 0, baseline = 0, used = 0, previousEnd = null;
  for (let runner of [...runners].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))) {
    const tokens = runner.tokens, first = runner.first, cost = Number(runner.costUsd), model = ALIAS[String(runner.model ?? '').toLowerCase()] ?? runner.model;
    if (!tokens || !first || !Number.isFinite(cost) || cost <= 0 || claudeRequestCost(model, { input_tokens: 1 }) === null) continue;
    runner = { ...runner, model };
    const startCost = claudeRequestCost(runner.model, { input_tokens: first.input, cache_read_input_tokens: first.read, cache_creation_input_tokens: first.write }) ?? 0;
    const added = Math.max(0, (tokens.cacheCreate ?? 0) - first.write) + (tokens.output ?? 0);
    let mine = cost;
    if (used > 0) {
      const average = first.input + first.read + first.write + added / 2, requests = Math.max(runner.turns ?? 1, average > 0 ? (tokens.cacheRead ?? 0) / average : 0);
      const cold = previousEnd !== null && (runner.startedAt ?? 0) - previousEnd > CACHE_LIFE;
      const carried = (cold ? claudeRequestCost(runner.model, { cache_creation_input_tokens: carry }) + (requests - 1) * claudeRequestCost(runner.model, { cache_read_input_tokens: carry }) : requests * claudeRequestCost(runner.model, { cache_read_input_tokens: carry })) ?? 0;
      mine = Math.max(0, cost - startCost + carried);
    }
    actual += cost; baseline += mine; used++; carry += added;
    previousEnd = runner.lastTurnAt ?? runner.startedAt ?? previousEnd;
  }
  return used >= 2 && baseline > 0 ? { runners: used, actualUsd: round(actual, 4), baselineUsd: round(baseline, 4), ratio: round(actual / baseline) } : null;
}

// Files per runner from the closeout lines of the journal: `files`, and `since` (when the runner started) up to `at` (when it handed the task back).
// overlap: a runner changing a file at the same time as another runner of the topic (what would conflict when both are merged); rework: a file a later runner opened again after an
// earlier one had handed it back. Both are counted over the runners and files that were reported at all.
export function reworkOf(closeouts) {
  const done = closeouts.filter(line => Array.isArray(line.files) && line.files.length && line.topic);
  const out = new Map();
  for (const line of done) { const list = out.get(line.topic) ?? []; list.push(line); out.set(line.topic, list); }
  const result = new Map();
  for (const [topic, lines] of out) {
    const window = line => [Number.isFinite(line.since) ? line.since : line.at, line.at];
    const clashed = new Set(), reopened = new Set(), every = new Set();
    for (const a of lines) for (const file of a.files) every.add(file);
    for (const [i, a] of lines.entries()) for (const [j, b] of lines.entries()) {
      if (j <= i || a.runner === b.runner) continue;
      const shared = a.files.filter(file => b.files.includes(file));
      if (!shared.length) continue;
      const [as, ae] = window(a), [bs, be] = window(b);
      if (as < be && bs < ae) { clashed.add(a.runner); clashed.add(b.runner); } else for (const file of shared) reopened.add(file);
    }
    result.set(topic, { runners: new Set(lines.map(line => line.runner)).size, overlapping: clashed.size, files: every.size, reopened: reopened.size });
  }
  return result;
}

// journal: the last lines of the journal; runners: the ledger's; topics: [{ id, title, version, ...stats lines: lines }]; now; mode: the app-wide contextMode
export function efficiencyOf({ journal = [], runners = [], topics = [], now = Date.now(), mode = 'auto' }) {
  const kind = name => journal.filter(line => line.kind === name);
  const firsts = kind('first_request'), packed = kind('session_start'), choices = kind('choice'), reads = kind('amend_read'), steers = kind('steer'), swaps = kind('orch_swap'), primers = kind('orch_primer'), swapStarts = kind('orch_first_request'), gates = kind('start_gate');
  const total = runners.reduce((sum, runner) => { const t = runner.tokens; if (!t) return sum; sum.read += Number(t.cacheRead) || 0; sum.all += (Number(t.input) || 0) + (Number(t.cacheRead) || 0) + (Number(t.cacheCreate) || 0); return sum; }, { read: 0, all: 0 });
  const fresh = firsts.filter(line => line.pack), hits = fresh.map(line => line.hit).filter(Number.isFinite);
  const byTopic = new Map(topics.map(topic => [topic.id, topic]));
  const reworked = reworkOf(kind('closeout')), merges = kind('merge'); // `merge` lines: written by whoever merges (none does inside ADE today); counted when present
  const viaOf = way => reads.filter(line => line.via === way).length;
  const out = {
    at: now, mode,
    sessions: { sessionHit: total.all ? round(total.read / total.all) : null, packed: packed.length, started: runners.length, firstRequests: firsts.length, startHit: round(mean(hits)), startHitMin: hits.length ? round(Math.min(...hits)) : null, startWrite: round(mean(fresh.map(line => line.write)), 0),
      startInstructions: packed.filter(line => line.where === 'instructions').length, startMessage: packed.filter(line => line.where === 'message').length },
    gate: { waits: gates.length, avoided: gates.filter(line => line.avoided).length, timeouts: gates.filter(line => line.role === 'timeout').length, waitMs: round(mean(gates.map(line => line.waitedMs).filter(Number.isFinite)), 0), maxWaitMs: gates.length ? Math.max(...gates.map(line => Number(line.waitedMs) || 0)) : null },
    choices: { continued: choices.filter(line => line.chose === 'continue').length, fresh: choices.filter(line => line.chose === 'fresh').length, againstAdvice: choices.filter(line => line.chose === 'continue' && line.advice === 'fresh').length },
    mail: { amended: kind('amend').length, read: reads.length, viaStep: viaOf('task_step'), viaTurn: viaOf('turn'), viaSteer: viaOf('steer'), viaStop: viaOf('stop'), steers: breakIns(steers).all, framed: breakIns(steers).framed, waitMs: round(mean(reads.map(line => line.waitedMs).filter(Number.isFinite)), 0) },
    closeouts: { total: kind('closeout').length, none: kind('closeout').filter(line => line.none).length, auto: kind('closeout').filter(line => line.auto).length, withDetail: kind('closeout').filter(line => line.detail).length },
    orchestrator: { swaps: swaps.length, bySize: swaps.filter(line => line.why === 'size').length, byIdle: swaps.filter(line => line.why === 'idle').length, primerChars: round(mean(primers.map(line => line.chars)), 0), startHit: round(mean(swapStarts.map(line => line.hit).filter(Number.isFinite))) },
    topics: topics.map(topic => {
      const mine = runners.filter(runner => runner.topicId === topic.id), lines = topic.lines ?? [], hitsOf = mine.map(runner => runner.first?.hit).filter(Number.isFinite);
      const count = name => lines.filter(line => line.kind === name).length;
      const base = baselineOf(mine), work = reworked.get(topic.id);
      return { id: topic.id, title: topic.title, version: topic.version, runners: mine.length, costUsd: round(mine.reduce((sum, runner) => sum + (runner.costUsd ?? 0), 0), 4), turns: mine.reduce((sum, runner) => sum + (runner.turns ?? 0), 0), startHit: round(mean(hitsOf)),
        baselineUsd: base?.baselineUsd ?? null, costRatio: base?.ratio ?? null, overlapping: work?.overlapping ?? 0, reportedRunners: work?.runners ?? 0, reopened: work?.reopened ?? 0, reportedFiles: work?.files ?? 0, endedAt: Math.max(0, ...mine.map(runner => runner.startedAt ?? 0)),
        folds: count('fold'), unchanged: count('pack_unchanged'), edits: count('edit'), reverts: count('revert'), closeouts: count('closeout'), lookups: count('detail_lookup'), emptyLookups: lines.filter(line => line.kind === 'detail_lookup' && !line.hits).length };
    }),
    signals: []
  };
  // Over every topic that has a ratio: the new way's cost against the continued-session baseline (9, row 1), the share of runners that changed files at the same time as a sibling
  // (a proxy for 9, row 6), and the files a later runner opened again (rework). `merges` are real merge results where something reported them.
  const priced = out.topics.filter(topic => topic.costRatio !== null), overlap = out.topics.reduce((sum, topic) => sum + topic.overlapping, 0), reported = out.topics.reduce((sum, topic) => sum + topic.reportedRunners, 0);
  const reopened = out.topics.reduce((sum, topic) => sum + topic.reopened, 0), filesSeen = out.topics.reduce((sum, topic) => sum + topic.reportedFiles, 0);
  out.cost = { topics: priced.length, actualUsd: round(priced.reduce((sum, topic) => sum + topic.costUsd, 0), 4), baselineUsd: round(priced.reduce((sum, topic) => sum + topic.baselineUsd, 0), 4), ratio: null };
  out.cost.ratio = out.cost.baselineUsd > 0 ? round(out.cost.actualUsd / out.cost.baselineUsd) : null;
  out.merge = { runners: reported, overlapping: overlap, overlapShare: reported ? round(overlap / reported) : null, merges: merges.length, conflicts: merges.filter(line => line.conflict || line.failed).length, conflictShare: merges.length ? round(merges.filter(line => line.conflict || line.failed).length / merges.length) : null };
  out.rework = { files: filesSeen, reopened, share: filesSeen ? round(reopened / filesSeen) : null };
  // `text` is for the orchestrator (overview), `data` the numbers the board words in the user's language (Efficiency.tsx).
  const signal = (id, text, topic, data) => out.signals.push({ id, level: 'warn', text, ...(topic && { topic }), ...(data && { data }) });
  const last = [...priced].sort((a, b) => b.endedAt - a.endedAt).slice(0, SIGNALS.costRatioTopics);
  if (last.length >= SIGNALS.costRatioTopics && last.every(topic => topic.costRatio > SIGNALS.costRatio))
    signal('cost_ratio', `The last ${last.length} topics cost ${last.map(topic => `${topic.costRatio}x`).join(', ')} of what one continued session is estimated to have cost (over ${SIGNALS.costRatio}x): prefer continuing for this project (contextMode).`, undefined, { n: last.length, ratios: last.map(topic => topic.costRatio), over: SIGNALS.costRatio });
  const byMerges = out.merge.merges >= SIGNALS.mergeSamples, clash = byMerges ? out.merge.conflictShare : out.merge.runners >= SIGNALS.mergeSamples ? out.merge.overlapShare : null;
  if (clash !== null && clash > SIGNALS.mergeConflict)
    signal('merge', `${Math.round(clash * 100)}% of ${byMerges ? 'merges conflicted or failed' : 'runners changed the same files as a sibling at the same time'} (over ${Math.round(SIGNALS.mergeConflict * 100)}%): run fewer in parallel and map the areas.`, undefined, { share: clash, over: SIGNALS.mergeConflict, merges: byMerges });
  const cold = runners.filter(runner => warmMiss(runner, runners, now));
  if (cold.length >= SIGNALS.coldMisses)
    signal('start_cache', `${cold.length} new sessions in the last day read nothing from the cache on their first request although a session of the same agent, model and tool list had warmed the shared prefix within the hour: something in front of the instructions differs (the instructions' start).`, undefined, { n: cold.length });
  const lately = breakIns(steers.filter(line => now - line.at < DAY)).unframed.length;
  if (lately > SIGNALS.steersPerDay) signal('steer', `${lately} messages broke into a running turn in the last day without going through the mailbox (over ${SIGNALS.steersPerDay}): the mailbox is meant to make that rare.`, undefined, { n: lately, over: SIGNALS.steersPerDay });
  for (const topic of out.topics) {
    const recent = (byTopic.get(topic.id)?.lines ?? []).filter(line => ['fold', 'edit', 'revert'].includes(line.kind) && line.changed !== false && now - line.at < HOUR).length;
    if (recent > SIGNALS.revisionsPerHour) signal('revisions', `The understanding of "${topic.title}" was rewritten ${recent} times in the last hour (over ${SIGNALS.revisionsPerHour}): every rewrite makes the next session's start miss the shared prefix.`, topic.id, { n: recent, over: SIGNALS.revisionsPerHour, title: topic.title });
    if (topic.edits + topic.reverts >= SIGNALS.userEdits && (byTopic.get(topic.id)?.lines ?? []).some(line => ['edit', 'revert'].includes(line.kind) && line.by !== 'orchestrator' && line.by !== 'ade')) signal('user_edits', `The user changed or reverted the understanding of "${topic.title}" ${topic.edits + topic.reverts} times: it was wrong in their eyes. Check it before the next session starts from it.`, topic.id, { n: topic.edits + topic.reverts, title: topic.title });
  }
  return out;
}
