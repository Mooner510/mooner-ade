// The orchestrator's thin session (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.6). An orchestrator does not work itself, so what it must carry from one session to the next is small
// and ADE already knows it: the ledger (tasks, runners, questions), the journal (decisions, what happened) and its own last words. When its turn has ended and it is quiet,
// ADE starts the next CLI session in the same chat (chat.js reset({ swap })) and the first message of that session carries what this module writes. No model is asked to
// summarize (a summary request on an old session pays the whole cold conversation again, which is the dearest thing there is).
//   L1o  what does not change: the orchestrator's projects and access, the runner defaults, the finish line, the decisions it kept
//   L2o  the open tasks and the topics
//   L3o  now: each runner in a line, what waits on the user, and what changed since the old session last looked (computed from the ledger, not from a queue in memory)
//   L4o  the user's last words and its own last answer; what came in now follows the text
// Pure: runners.js reads the data and hands it over.
export const THIN = {
  idleMs: 10 * 60_000, // quiet for this long, and its prompt cache has run out (5 minutes, or the hour of an extended one): going on rewrites the whole conversation at full price
  maxTokens: 60_000, // a conversation that grew this much past what its session started with is swapped as soon as its turn ends
  floorTokens: 8_000, // a smaller one is not worth a new session: the layers cost about this much themselves
  gapMs: 5 * 60_000, // two swaps are at least this far apart
  users: 3, userChars: 1_200, answerChars: 1_500, decisions: 12, runnerChars: 240, size: 22_000
};

const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const clipEnd = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `…${flat.slice(1 - max)}` : flat; };
const ago = ms => { const minutes = Math.max(0, Math.round(ms / 60_000)); return minutes < 1 ? 'just now' : minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`; };

// { why: 'size' | 'idle', tokens, idleMin? } when the orchestrator's session should be swapped now, else null.
//   state: its chat's state; lastEventAt: when its chat last wrote anything; lastSwapAt: the last swap; asked: how many questions wait for the user
//   base: the tokens its session started with (its first request: tools, instructions, the primer), 0 when not known
// The size is what the conversation added, not what it holds: a new session starts with all of `base` again, so only the growth is what a swap saves. Seen with the
// size alone: an orchestrator's session started at 61k tokens (106 tools, its instructions, the primer) against a limit of 60k, so each one was swapped at the first
// quiet moment five minutes later, 134 times in two and a half days, each writing about 27k tokens for nothing and starting the orchestrator from the primer again.
// And a quiet one is swapped only once its cache has run out: on an hour's cache a swap after ten minutes threw away a warm conversation to write a new one.
export function swapDue({ state, at, lastEventAt = 0, lastSwapAt = 0, asked = 0, base = 0 }) {
  if (!state || state.status !== 'idle' || state.liveTasks?.length || state.approvals?.length) return null;
  const tokens = Number.isFinite(state.contextTokens) ? state.contextTokens : undefined;
  if (tokens === undefined || tokens < THIN.floorTokens) return null;
  if (asked > 0) return null; // the question and what the user answers belong to this conversation
  if (lastSwapAt && at - lastSwapAt < THIN.gapMs) return null;
  if (tokens > (Number.isFinite(base) && base > 0 ? base : 0) + THIN.maxTokens) return { why: 'size', tokens };
  // Without a reading of its cache the ten minutes alone decide, as before.
  const cache = state.cache, warm = Number.isFinite(cache?.at) && cache?.ttl > 0 && at < cache.at + cache.ttl * 1000;
  if (lastEventAt && at - lastEventAt >= THIN.idleMs && !warm) return { why: 'idle', tokens, idleMin: Math.round((at - lastEventAt) / 60_000) };
  return null;
}
// What a chat's session started with: the tokens of its first request since it began (after the last divider: a swap, a clear), 0 when it made none yet.
export function sessionBase(events = []) {
  for (let at = events.findLastIndex(event => event?.kind === 'divider') + 1; at < events.length; at++) {
    const event = events[at];
    if (event?.kind !== 'message' || event.role === 'user' || event.parentToolUseId || !event.usage) continue;
    return (Number(event.usage.input) || 0) + (Number(event.usage.cacheRead) || 0) + (Number(event.usage.cacheCreate) || 0);
  }
  return 0;
}

const stepsOf = task => {
  const steps = task.steps ?? [], done = steps.filter(step => /^\[x\]/.test(step)).length, doing = steps.find(step => /^\[~\]/.test(step));
  return steps.length ? ` ${done}/${steps.length} steps${doing ? `, now: ${clip(doing.replace(/^\[~\]\s*/, ''), 80)}` : ''}` : '';
};

// What changed since the old session last looked, as lines: runner turns and reports, questions opened or answered, limits. `ledger` and `journal` are the records.
export function changesSince({ ledger, journal = [], since, at }) {
  if (!Number.isFinite(since) || since <= 0) return [];
  const lines = [];
  for (const runner of ledger?.runners ?? []) {
    if (runner.state === 'archived') continue;
    const name = `runner ${String(runner.id).slice(0, 8)} "${clip(runner.title, 50)}"`;
    if (runner.report?.at > since) lines.push({ at: runner.report.at, text: `${name} reported ${runner.report.status}: ${clip(runner.report.summary, 160)}` });
    else if (runner.lastTurnAt > since) lines.push({ at: runner.lastTurnAt, text: `${name} ended a turn ${ago(at - runner.lastTurnAt)}` });
    if (runner.closedAt > since) lines.push({ at: runner.closedAt, text: `${name} was closed (${runner.state})` });
  }
  for (const ask of ledger?.asks ?? []) {
    if (ask.at > since && ask.state === 'open') lines.push({ at: ask.at, text: `a question to the user was opened by ${ask.by === 'orchestrator' ? 'you' : `runner ${String(ask.by).slice(0, 8)}`}: ${clip(ask.question, 140)}` });
    else if (ask.closedAt > since) lines.push({ at: ask.closedAt, text: `a question to the user was ${ask.state === 'answered' ? 'answered' : ask.state}: ${clip(ask.question, 100)}${ask.answer ? ` → ${clip(Array.isArray(ask.answer) ? ask.answer.join(', ') : ask.answer?.text ?? ask.answer, 160)}` : ''}` });
  }
  for (const item of journal) {
    if (!(item.at > since)) continue;
    if (item.kind === 'limit_stop') lines.push({ at: item.at, text: `a spending or usage limit stopped runners: ${clip(item.rule ?? item.reason ?? '', 120)}` });
    else if (item.kind === 'limit_clear') lines.push({ at: item.at, text: 'a limit was cleared' });
  }
  return lines.sort((a, b) => a.at - b.at).slice(-30).map(line => line.text);
}

// The message's first part for the first turn of a new session. `overview` is what the overview tool returns; `users` the user's last words (newest first), `answer` the old
// session's last answer. Within THIN.size characters: the lists that grow (decisions, tasks, runners, changes) shrink step by step, the base and the last words never do.
// `topics`: how many topics it lists (the newest; overview lists the rest).
const FIT = [{ decisions: 12, runnerChars: 240, tasks: 40, runners: 40, changes: 30, topics: 8 }, { decisions: 6, runnerChars: 100, tasks: 25, runners: 25, changes: 15, topics: 5 }, { decisions: 3, runnerChars: 0, tasks: 12, runners: 12, changes: 8, topics: 3 }];
export function primerText({ tag, overview = {}, changes = [], users = [], answer = '', at, since }) {
  const head = `[ADE orchestration${tag ? ` #${tag}` : ''}] ADE wrote this, not the user: it started a new session of this conversation for you. The user's screen still shows the whole conversation; you start from ADE's records below instead of from it. Read more with overview, runner_read and runner_search; your own earlier words are found with history_search. What came in now follows the last line.`;
  const own = overview.orchestrator ?? {}, limits = overview.limits ?? {};
  // The runners that matter now come first, so a cap never drops them: those on an open task, then the live ones, then the newest. The ledger lists them
  // oldest first, and cutting that list kept 40 old parked runners while the two at work were left out (seen with 58 runners).
  const openTasks = new Set((overview.tasks ?? []).map(task => task.id)), all = (overview.runners ?? []).filter(item => item.state !== 'archived');
  const kept = all.map((item, index) => ({ item, index, rank: (openTasks.has(item.task ?? item.taskId) ? 0 : 2) + (item.state === 'live' ? 0 : 1) }))
    .sort((a, b) => a.rank - b.rank || b.index - a.index).map(entry => entry.item);
  const render = cap => {
    const decisions = (overview.decisions ?? []).slice(-cap.decisions);
    const base = [`## Base`, `- You are "${clip(own.title, 60)}", access ${own.access ?? 'listed'}. Projects: ${(own.projects ?? []).map(item => clip(item?.root ?? item?.name ?? item, 80)).join('; ') || 'none listed'}.`,
      `- Runners: up to ${limits.maxActive ?? '?'} at once, ${limits.live ?? 0} live now. Finish line: ${clip(typeof limits.finish === 'string' ? limits.finish : JSON.stringify(limits.finish ?? ''), 200)}.`,
      ...(limits.runnerDefault ? [`- Runner defaults: ${clip(JSON.stringify(limits.runnerDefault), 240)}.`] : []),
      ...(overview.knowledge ? [`- Knowledge store: ${clip(typeof overview.knowledge === 'string' ? overview.knowledge : JSON.stringify(overview.knowledge), 200)}.`] : []),
      `## Decisions you kept (decision_log, oldest first)`, ...(decisions.length ? decisions.map(item => `- ${clip(item.text, 260)}`) : ['- none'])];
    const tasks = (overview.tasks ?? []).slice(0, cap.tasks).map(task => `- ${String(task.id).slice(0, 8)} "${clip(task.title, 70)}" [${task.status}]${task.blocked_on ? ` waits on ${task.blocked_on.kind}: ${clip(task.blocked_on.what, 100)}${task.blocked_on.until ?? task.blocked_on.next_check ? ` (next look ${task.blocked_on.until ?? task.blocked_on.next_check})` : ''}` : ''}${task.status !== 'waiting' && !task.runners?.length ? ' — no runner on it' : ''}${stepsOf(task)}${task.summary ? ` — ${clip(task.summary, 120)}` : ''}${task.runners?.length ? ` (runners ${task.runners.map(id => String(id).slice(0, 8)).join(', ')})` : ''}`);
    const closed = (overview.closed ?? []).map(task => `"${clip(task.title, 50)}" (${task.status})`).join('; ');
    // The topic list is the part of this text that grows with the orchestrator's age, and most of it is old work (44 topics were 3.5k of its 5.4k characters, and the cap
    // was applied from the oldest end): the newest come, oldest of them first; the others are found again with overview.
    const allTopics = overview.topics ?? [], listed = allTopics.slice(-cap.topics);
    const topics = listed.map(topic => `- topic "${clip(topic.title, 60)}" (${topic.id}): understanding v${topic.version}, ${topic.sessions} session${topic.sessions === 1 ? '' : 's'} on it${topic.unfolded ? `, ${topic.unfolded} not folded yet` : ''}`);
    const work = [`## Open tasks and topics`, ...(tasks.length ? tasks : ['- no open task']), ...(closed ? [`- recently closed: ${closed}`] : []), ...topics, ...(allTopics.length > listed.length ? [`- and ${allTopics.length - listed.length} older topic${allTopics.length - listed.length === 1 ? '' : 's'} not listed here (overview lists them)`] : [])];
    const runners = kept.slice(0, cap.runners).map(item => `- ${String(item.id).slice(0, 8)} "${clip(item.title, 60)}" ${item.agent ?? ''} in ${item.project ?? '?'}: ${item.state}/${item.status}${item.flags?.length ? ` [${item.flags.join(', ')}]` : ''}${item.task ?? item.taskId ? ` task ${String(item.task ?? item.taskId).slice(0, 8)}` : ''}${item.advice ? ` · ${item.advice}` : ''}${item.mail ? ` · mail ${JSON.stringify(item.mail)}` : ''}${item.lastAnswer && cap.runnerChars ? ` — ${clipEnd(item.lastAnswer, cap.runnerChars)}` : ''}`);
    const asked = (overview.asked ?? []).map(item => `- waits on the user: ${clip(item.question ?? item.ask?.question ?? '', 160)}`);
    const rest = kept.length - runners.length;
    const now = [`## Now (${at ? new Date(at).toISOString() : 'at the start of this session'})`, ...(runners.length ? runners : ['- no runner']), ...(rest > 0 ? [`- and ${rest} older runner${rest === 1 ? '' : 's'} on no open task, not listed here (overview lists them)`] : []), ...asked];
    const seen = [`## Since the old session last looked${since && at ? ` (${ago(at - since)})` : ''}`, ...(changes.length ? changes.slice(-cap.changes).map(line => `- ${line}`) : ['- nothing in the records changed'])];
    const words = [`## The last of the conversation`, ...(users.length ? [`The user's last words, newest first (theirs, verbatim):`, ...users.map(item => `> ${clip(item.text ?? item, THIN.userChars)}`)] : ['The user wrote nothing yet.']),
      ...(answer ? [`Your last answer: ${clip(answer, THIN.answerChars)}`] : [])];
    return `${head}\n\n${[...base, ...work, ...now, ...seen, ...words].join('\n')}\n\n--- What came in now follows. Text after this line is the message of the moment: ADE's notice, or the user's words. ---\n`;
  };
  let text = '';
  for (const cap of FIT) { text = render(cap); if (text.length <= THIN.size) break; }
  return text;
}
