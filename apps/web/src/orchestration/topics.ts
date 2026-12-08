// The orchestration screen's unit, the 대주제 (a topic), and what is read about it (docs/plan/orchestration-redesign, 7차 시안).
// A topic groups the tasks of one subject. What is understood about it comes from the topic's context layer on the server (docs/plan/ORCH_CONTEXT_PACK_20261208.md
// 5.1: L2 `understanding.md`, which a session folds at its closeout), read through `orch/topics` (see `TopicRecord`). Where the server has no such route yet,
// or no topic holds a task, a task is a topic of its own and its overview says it is not summed up yet: the screen works the same, with less to read.
// Everything here is plain functions over the board, so it is tested without a screen (tests/orch-topics.test.mjs).
import type { Board, BoardRunner, OrchTask } from './store';

// What `orch/topics` answers (one per topic): the id of the topic's folder, the version of its understanding and who wrote it last, the text (Markdown:
// a `# title` line, free lines, then the sections `## Decided`, `## Learned`, `## Pitfalls`, `## Open`, `## Touched`; the sections `## Why`, `## Look` and
// `## Map` are read too when an overview writer adds them), how many closeouts wait to be folded into it, the earlier versions and the detail index.
export type TopicRecord = {
  id: string; title: string; version: number; updatedAt?: number; updatedBy?: string; understanding: string; taskIds?: string[]; pending?: number;
  versions?: { version: number; at: number; by: string }[]; details?: { id: string; at: number; title: string; line: string }[];
};

export type SubState = 'ask' | 'problem' | 'work' | 'wait' | 'done';
export const SUB_LABEL: Record<SubState, string> = { ask: '내 결정', problem: '문제', work: '진행 중', wait: '대기', done: '끝남' };
export const SUB_ORDER: SubState[] = ['ask', 'problem', 'work', 'wait', 'done'];
// One line of a topic's work: a task of the ledger, or a runner that has no task.
export type Sub = { key: string; task?: OrchTask; title: string; state: SubState; runners: BoardRunner[]; cost: number; line?: string; at: number };
export type Topic = {
  id: string; title: string; record?: TopicRecord; derived: boolean; subs: Sub[]; counts: Record<SubState, number>; asks: number; problems: number;
  fresh: OrchTask[]; cost: number; rank: number; at: number; closed: boolean;
};

const OPEN: OrchTask['status'][] = ['active', 'waiting'];
const asking = (runner: BoardRunner) => Boolean(runner.approvals || runner.asked || runner.status === 'attention');
const settledReport = (runner: BoardRunner) => runner.report?.status === 'done';

// A task on waiting for a stated reason other than an error (the user's answer, a time, someone else): a plain wait, whatever its runner's last report says
// ("blocked" is how a runner reports that it stopped for it).
export const plainWait = (task: OrchTask | undefined) => task?.status === 'waiting' && Boolean(task.blockedOn) && task.blockedOn!.kind !== 'error';

// Where one line of work stands, what waits on the user first: a question, a failure, work in progress, waiting, done.
export function subState(task: OrchTask | undefined, runners: BoardRunner[], asks = 0): SubState {
  if (asks > 0 || runners.some(asking)) return 'ask';
  if (task?.status === 'failed' || runners.some(runner => runner.report?.status === 'failed' || (runner.report?.status === 'blocked' && !plainWait(task)))) return 'problem';
  if (runners.some(runner => runner.status === 'working')) return 'work';
  if (task && !OPEN.includes(task.status)) return 'done';
  if (runners.length && runners.every(settledReport)) return 'done';
  if (!task) return runners.some(runner => runner.state === 'live') ? 'wait' : 'done';
  return 'wait';
}

// The topic a task belongs to: the one the ledger names, else the one whose record lists it, else its own.
const topicOf = (task: OrchTask, records: TopicRecord[]) => (task as OrchTask & { topicId?: string }).topicId ?? records.find(record => record.taskIds?.includes(task.id))?.id ?? `t:${task.id}`;

export type BuildOptions = {
  // How many questions wait on each runner (the inbox's cards).
  asks?: ReadonlyMap<string, number>;
  // When the user last looked at each topic's results (a topic never opened counts from `base`).
  seen?: Readonly<Record<string, number>>; base?: number;
};
export function buildTopics(board: Board | null, records: TopicRecord[] = [], options: BuildOptions = {}): Topic[] {
  if (!board) return [];
  const byRunner = new Map(board.runners.map(runner => [runner.id, runner])), asks = options.asks ?? new Map<string, number>(), seen = options.seen ?? {}, base = options.base ?? 0;
  const groups = new Map<string, { id: string; title: string; subs: Sub[] }>(), recordOf = new Map(records.map(record => [record.id, record]));
  const group = (id: string, title: string) => { let found = groups.get(id); if (!found) { found = { id, title, subs: [] }; groups.set(id, found); } return found; };
  const placed = new Set<string>();
  for (const task of board.tasks) {
    const id = topicOf(task, records), runners = task.runnerIds.map(runnerId => byRunner.get(runnerId)).filter((runner): runner is BoardRunner => Boolean(runner) && runner!.state !== 'archived');
    runners.forEach(runner => placed.add(runner.id));
    const live = task.runnerIds.map(runnerId => byRunner.get(runnerId)).filter((runner): runner is BoardRunner => Boolean(runner));
    const state = subState(task, runners, live.reduce((sum, runner) => sum + (asks.get(runner.id) ?? 0), 0));
    const last = runners.map(runner => runner.asked ?? runner.report?.summary ?? runner.lastLine).find(Boolean) ?? task.summary;
    group(id, recordOf.get(id)?.title ?? task.title).subs.push({ key: task.id, task, title: task.title, state, runners, cost: live.reduce((sum, runner) => sum + runner.costUsd, 0), line: last, at: task.updatedAt });
  }
  // A runner on no task that is still around, or still has something to say, is a line of its own under one heading.
  const closedIds = new Set(board.tasks.filter(task => !OPEN.includes(task.status)).flatMap(task => task.runnerIds));
  for (const runner of board.runners) {
    if (runner.state === 'archived' || placed.has(runner.id) || (closedIds.has(runner.id) && runner.status !== 'working' && !asking(runner))) continue;
    group('~loose', '작업 없는 러너').subs.push({ key: `r:${runner.id}`, title: runner.title, state: subState(undefined, [runner], asks.get(runner.id) ?? 0), runners: [runner], cost: runner.costUsd, line: runner.asked ?? runner.report?.summary ?? runner.lastLine, at: runner.lastTurnAt ?? runner.startedAt });
  }
  for (const record of records) if (!groups.has(record.id)) group(record.id, record.title);
  const out = [...groups.values()].map<Topic>(raw => {
    const record = recordOf.get(raw.id), subs = raw.subs.sort((a, b) => SUB_ORDER.indexOf(a.state) - SUB_ORDER.indexOf(b.state) || b.at - a.at);
    const counts = Object.fromEntries(SUB_ORDER.map(state => [state, subs.filter(sub => sub.state === state).length])) as Record<SubState, number>;
    const since = seen[raw.id] ?? base, fresh = subs.flatMap(sub => sub.task && sub.task.status === 'done' && (sub.task.closedAt ?? sub.task.updatedAt) > since ? [sub.task] : []);
    const rank = counts.ask ? 0 : counts.problem ? 1 : fresh.length ? 2 : counts.work ? 3 : counts.wait ? 4 : 5;
    return { id: raw.id, title: raw.title, record, derived: !record, subs, counts, asks: counts.ask, problems: counts.problem, fresh, cost: subs.reduce((sum, sub) => sum + sub.cost, 0), rank, at: Math.max(0, ...subs.map(sub => sub.at), record?.updatedAt ?? 0), closed: subs.every(sub => sub.state === 'done') && !fresh.length };
  });
  // What waits on the user first, then trouble, then what is new, then what is running; inside a rank, the latest first.
  return out.sort((a, b) => a.rank - b.rank || b.at - a.at);
}

// ---- the overview text: what the topic's understanding says, in the parts the overview shows ----
export type Brief = {
  def: string; why: string[]; look: string[]; decided: { text: string; by: 'me' | 'assumed' | null }[]; map: string[]; open: string[]; learned: string[]; pitfalls: string[]; empty: boolean;
};
const bullets = (text: string) => text.split('\n').map(line => /^\s*[-*]\s+(.*)$/.exec(line)?.[1]?.trim()).filter((line): line is string => Boolean(line));
const BY_ME = /\s*\((?:the user said so|사용자[^)]*)\)\s*$/i, BY_GUESS = /\s*\((?:assumed|가정[^)]*)\)\s*$/i;
const SECTIONS: Record<string, keyof Brief | 'touched'> = { why: 'why', look: 'look', map: 'map', decided: 'decided', learned: 'learned', pitfalls: 'pitfalls', open: 'open', touched: 'touched' };
export function parseBrief(text: string): Brief {
  const out: Brief = { def: '', why: [], look: [], decided: [], map: [], open: [], learned: [], pitfalls: [], empty: true }, touched: string[] = [];
  const parts = String(text ?? '').replace(/\r\n?/g, '\n').split(/\n(?=## )/), head: string[] = [];
  for (const part of parts) {
    const match = /^## (\w+)[ \t]*\n?([\s\S]*)$/.exec(part), field = match ? SECTIONS[match[1]!.toLowerCase()] : undefined;
    if (!match || !field) { head.push(part.replace(/^# .*\n?/, '').trim()); continue; }
    const body = match[2] ?? '';
    // A line under a known heading that is no bullet is somebody's own words: the overview keeps it with the free lines.
    const own = body.split('\n').filter(line => line.trim() && !/^\s*[-*]\s+/.test(line)).join('\n');
    if (own) head.push(own);
    const list = bullets(body);
    if (field === 'decided') out.decided = list.map(line => {
      const mine = line.match(BY_ME), guess = line.match(BY_GUESS), cut = mine ?? guess;
      return { text: cut ? line.slice(0, cut.index).trim() : line, by: mine ? 'me' : guess ? 'assumed' : null };
    });
    else if (field === 'touched') touched.push(...list);
    else if (field === 'why' || field === 'look' || field === 'map' || field === 'open' || field === 'learned' || field === 'pitfalls') out[field] = list.length || field === 'open' || field === 'learned' || field === 'pitfalls' ? list : body.split(/\n{2,}/).map(item => item.trim()).filter(Boolean);
  }
  const free = head.filter(Boolean).join('\n\n').split(/\n{2,}/).map(item => item.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  // The first free line is the one-line definition (the summary's first line); the rest tells why.
  if (free.length) { out.def = free[0]!; if (!out.why.length) out.why = free.slice(1); }
  if (!out.map.length) out.map = touched;
  out.empty = !out.def && !out.why.length && !out.look.length && !out.decided.length && !out.map.length && !out.open.length;
  return out;
}

// ---- small words ----
export const ago = (at: number, now = Date.now()) => {
  const min = Math.max(0, Math.floor((now - at) / 60000));
  return min < 1 ? '방금' : min < 60 ? `${min}분 전` : min < 1440 ? `${Math.floor(min / 60)}시간 전` : `${Math.floor(min / 1440)}일 전`;
};
export const markOf = (title: string) => (Array.from(title.trim())[0] ?? '·').toUpperCase();
// How a topic's work stands, in the words the cards use.
export const subSummary = (counts: Record<SubState, number>) => SUB_ORDER.filter(state => counts[state] > 0).map(state => `${SUB_LABEL[state]} ${counts[state]}`).join(' · ');
