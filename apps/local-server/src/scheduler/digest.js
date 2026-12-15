// What an agent reads of a run instead of its whole output (docs/SCHEDULER.md "에이전트가 읽는 요약"): the lines that tell why it failed, with a
// little context, and the last lines. A build log of thousands of lines comes back as a few dozen, so the agent's context keeps only what matters.
import { plainText } from './template.js';

export const DIGEST_LIMITS = { tail: 200, chars: 12_000, context: 5 };
const GREP_LIMITS = { pattern: 200, line: 2000 };
// A line that says something went wrong. Words, not substrings: "errors: 0" and "no warnings" still match, which is fine; a passing run shows only its tail.
// Korean has no word edges to \b on, so its words match as they are: "오류", "실패했습니다", "찾을 수 없습니다", "권한이 거부".
const PROBLEM = /\b(error|errors|err!|fail|failed|failing|failure|fatal|panic|exception|traceback|assertion|cannot|could not|not found|undefined reference|segmentation fault|denied)\b|✖|✗|✘|×|⨯|오류|에러|실패|치명적|예외|찾을 수 없|할 수 없|거부되|거부됨|거부했/i;
const WARNING = /\b(warn|warning|warnings|deprecated)\b|⚠|경고|주의:|사용 중단|더 이상 사용되지/i;
const CLEAN = /^\s*(0 errors?|no errors?|errors?: 0|0 failed|failed: 0|fail 0|# fail 0)\b|^\s*(오류|실패|에러)\s*:?\s*0\s*(건|개)?\s*$|(오류|실패|에러)\s*(없음|없습니다|0건|0개)/i;

// The output as lines a person would see: colours gone, a line redrawn with \r kept as its last state, blank lines dropped.
export function outputLines(text) {
  return plainText(String(text ?? '')).split('\n').map(line => (line.split('\r').filter(part => part.trim()).at(-1) ?? '').replace(/\s+$/, '')).filter(line => line.trim());
}

const clipLine = line => line.length > 400 ? `${line.slice(0, 400)}…` : line;
// Line numbers (1-based) and their text, joined; a gap between kept lines shows as "…". A run of neighbouring lines that differ only in their numbers
// (progress, "module 12 ok") shows its first and last line around a count: a log's noise mostly looks like that. `pinned` lines (a match) are never folded.
const shape = line => line.replace(/\d+/g, '#');
function render(lines, keep, pinned = new Set()) {
  const sorted = [...keep].sort((a, b) => a - b), out = [];
  for (let at = 0; at < sorted.length;) {
    let end = at;
    if (!pinned.has(sorted[at])) while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1 && !pinned.has(sorted[end + 1]) && shape(lines[sorted[end + 1]]) === shape(lines[sorted[at]])) end++;
    if (at > 0 && sorted[at] > sorted[at - 1] + 1) out.push('…');
    if (end - at < 3) { for (let i = at; i <= end; i++) out.push(`${sorted[i] + 1}: ${clipLine(lines[sorted[i]])}`); at = end + 1; continue; }
    out.push(`${sorted[at] + 1}: ${clipLine(lines[sorted[at]])}`, `… (${end - at - 1}줄 비슷함)`, `${sorted[end] + 1}: ${clipLine(lines[sorted[end]])}`);
    at = end + 1;
  }
  return out.join('\n');
}
const fit = (text, chars) => text.length <= chars ? text : `… (앞부분 ${text.length - chars}자 생략)\n${text.slice(text.length - chars)}`;

// view: "digest" (problem lines with context, then the tail), "tail" (the last lines), "grep" (lines matching a pattern, with context).
// The run's status decides what a digest leads with: a run that ended well shows only its tail and the counts.
export function digestOutput(text, { view = 'digest', status = '', lines: tailCount = 30, grep = '', context = 2, chars = 6000 } = {}) {
  const lines = outputLines(text);
  const tailN = Math.min(Math.max(Number(tailCount) || 30, 1), DIGEST_LIMITS.tail);
  const around = Math.min(Math.max(Number.isInteger(context) ? context : 2, 0), DIGEST_LIMITS.context);
  const limit = Math.min(Math.max(Number(chars) || 6000, 500), DIGEST_LIMITS.chars);
  let problems = 0, warnings = 0;
  const problemAt = [];
  lines.forEach((line, index) => {
    if (PROBLEM.test(line) && !CLEAN.test(line)) { problems++; problemAt.push(index); } else if (WARNING.test(line)) warnings++;
  });
  const base = { lines: lines.length, problems, warnings };
  const tailFrom = Math.max(lines.length - tailN, 0);
  const tail = () => render(lines, lines.slice(tailFrom).map((_, offset) => tailFrom + offset), new Set(problemAt));
  if (view === 'tail') return { ...base, view, text: fit(tail(), limit) };
  if (view === 'grep') {
    // The agent's own pattern over this run's output, on the user's PC: kept short, and each line is cut before it is tried, so a slow pattern stays bounded.
    const source = String(grep);
    if (source.length > GREP_LIMITS.pattern) throw Object.assign(new Error(`grep 패턴은 ${GREP_LIMITS.pattern}자까지입니다.`), { code: 'INVALID_INPUT' });
    let pattern;
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- a short pattern the agent searches its own run's output with; lines are cut (GREP_LIMITS)
    try { pattern = new RegExp(source, 'i'); } catch (error) { throw Object.assign(new Error(`grep 패턴을 읽을 수 없습니다: ${error.message}`), { code: 'INVALID_INPUT' }); }
    const keep = new Set(), hits = lines.flatMap((line, index) => pattern.test(line.slice(0, GREP_LIMITS.line)) ? [index] : []);
    for (const index of hits) for (let at = Math.max(index - around, 0); at <= Math.min(index + around, lines.length - 1); at++) keep.add(at);
    return { ...base, view, matches: hits.length, text: fit(render(lines, keep, new Set(hits)), limit) };
  }
  // A digest: each problem line with `around` lines before and after (the same message repeated is kept once), then the tail.
  const keep = new Set(), seen = new Set();
  if (status !== 'done') {
    for (const index of problemAt) {
      const key = shape(lines[index]);
      if (seen.has(key)) continue;
      seen.add(key);
      for (let at = Math.max(index - around, 0); at <= Math.min(index + around, lines.length - 1); at++) if (at < tailFrom) keep.add(at);
    }
  }
  const head = keep.size ? render(lines, keep, new Set(problemAt)) : '';
  if (!head) return { ...base, view: 'digest', text: fit(tail(), limit) };
  // The tail gets up to half; the problems get the rest, their first ones when they do not fit (the first error is usually the cause).
  const tailText = fit(tail(), Math.floor(limit / 2)), room = limit - tailText.length;
  const shown = head.length > room ? `${head.slice(0, room).replace(/\n[^\n]*$/, '')}\n… (문제 줄이 더 있습니다: view "grep"으로 좁혀 보세요)` : head;
  return { ...base, view: 'digest', text: `${shown}\n── 마지막 ${lines.length - tailFrom}줄 ──\n${tailText}` };
}

// A run as an agent needs it: how it ended and why, without the window's bookkeeping (the agent knows the workflow it asked about; seconds, not timestamps).
const RUN_FIELDS = ['id', 'status', 'note', 'error', 'reason', 'message', 'lastLine', 'issue'];
export function briefRun(run, now = Date.now()) {
  if (!run) return null;
  const out = Object.fromEntries(RUN_FIELDS.filter(key => run[key] !== undefined && run[key] !== null && run[key] !== '').map(key => [key, run[key]]));
  if (run.startedAt) out.seconds = Math.round(((run.endedAt ?? now) - run.startedAt) / 100) / 10;
  // A workflow's nodes (id -> state): which ones ran and how each ended.
  if (run.nodes && typeof run.nodes === 'object') out.nodes = Object.fromEntries(Object.entries(run.nodes).filter(([, node]) => node?.status).map(([id, node]) => [id, `${node.status}${node.count > 1 ? ` ×${node.count}` : ''}${node.error ? `: ${node.error}` : ''}${node.waiting ? ' (답 기다림)' : ''}`]));
  if (run.failure) out.failure = { node: run.failure.node, nodeId: run.failure.nodeId, error: run.failure.error };
  // The files the run made (their paths), for an agent that wants to look at them.
  if (Array.isArray(run.artifacts) && run.artifacts.length) out.artifacts = run.artifacts.map(item => item.path);
  return out;
}
