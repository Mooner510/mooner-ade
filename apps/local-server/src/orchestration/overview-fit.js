// What the overview tool hands an orchestrator, kept to a size it can read (runners.js `overview` builds the whole of it; the primer of a swapped session reads that).
// Seen: every runner that was not ended came with its full line (about 1,300 characters: last words, report, git, why the advice), so with 42 resting runners the
// result was 85,000 characters, over what the CLI lets a tool return, and with 141 it was 250,000: for two and a half days each call came back as an error naming a
// file the orchestrator has no tool to open. Now the size follows what is going on, not how many runners ever worked:
//   in full     a runner that works or holds a session, one that waits (a question, mail, a flag, claims), one its orchestrator pinned, one on an open task
//   one line    a runner that rests with nothing waiting: the newest few, with what `runner_send` and `runner_read` need to go back to it
//   a count     the older ones of those (a closed task names its runners, and runner_search finds one by its words)
// and what is left is cut further, in steps, when it still does not fit. Pure.
export const FIT = {
  chars: 30_000, // the whole result as JSON. A result of 49,815 characters was still read and one of 85,643 was not; this leaves room for text that takes more tokens
  resting: 10, // resting runners listed in a line each
  answer: 160, summary: 200 // what is left of a runner's last words and report when the full lines alone do not fit
};

const clipEnd = (value, max) => { const text = String(value ?? ''); return text.length > max ? `…${text.slice(1 - max)}` : text; };
const clip = (value, max) => { const text = String(value ?? ''); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const size = value => JSON.stringify(value).length;

// A resting runner in a line: who it is, what it worked on and how it ended.
const line = runner => ({ id: runner.id, title: runner.title, state: runner.state, project: runner.project, agent: runner.agent, ...(runner.model && { model: runner.model }),
  ...(runner.task && { task: runner.task }), ...(runner.report && { report: { status: runner.report.status } }), costUsd: runner.costUsd, lastEventAt: runner.lastEventAt,
  ...((runner.git?.dirty > 0 || runner.git?.unpushed > 0) && { git: runner.git }), ...(runner.worktree && { worktree: true }), ...(runner.advice && { advice: runner.advice }) });
// The same runner with less of what it said, for a result that is still too big.
const shorter = runner => { const { adviceWhy: _why, swapLog: _log, ...rest } = runner; return { ...rest, ...(rest.lastAnswer && { lastAnswer: clipEnd(rest.lastAnswer, FIT.answer) }), ...(rest.report && { report: { ...rest.report, summary: clip(rest.report.summary, FIT.summary) } }) }; };

const waits = (runner, open) => runner.state !== 'parked' || runner.flags?.length > 0 || Boolean(runner.asked || runner.mail || runner.pinned || runner.claims) || open.has(runner.task);

export function fitOverview(overview, { chars = FIT.chars, resting = FIT.resting } = {}) {
  const all = overview?.runners;
  if (!Array.isArray(all)) return overview;
  const open = new Set((overview.tasks ?? []).map(task => task.id));
  const full = all.filter(runner => waits(runner, open)), rest = all.filter(runner => !waits(runner, open)).sort((a, b) => (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0));
  const build = (shown, listed, cut) => {
    const more = rest.length - listed;
    return { ...overview, runners: [...shown, ...rest.slice(0, listed).map(line)],
      ...(more > 0 && { resting: { more, note: `${more} older runner${more === 1 ? '' : 's'} that rest${more === 1 ? 's' : ''} with nothing waiting ${more === 1 ? 'is' : 'are'} not listed. Each still continues with runner_send: a task names its runners, and runner_search finds one by what it worked on.` } }),
      ...(cut && { cut: 'This did not fit in one result, so the runners come with less: runner_read shows what one said.' }) };
  };
  // In steps, each tried only when the one before is still too big: fewer resting lines, then less of what each runner said, then a line for every runner that does not work.
  let out = build(full, Math.min(resting, rest.length), false);
  if (size(out) <= chars) return out;
  out = build(full, 0, false);
  if (size(out) <= chars) return out;
  out = build(full.map(shorter), 0, true);
  if (size(out) <= chars) return out;
  return build(full.map(runner => runner.status === 'working' || runner.status === 'attention' ? shorter(runner) : { ...line(runner), ...(runner.flags?.length && { flags: runner.flags }), ...(runner.asked && { asked: runner.asked }), ...(runner.mail && { mail: runner.mail }), ...(runner.pinned && { pinned: true }) }), 0, true);
}
