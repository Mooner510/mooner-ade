// The orchestration screen's unit, the 작업 card (a topic on the server), and what is read about it (docs/plan/orchestration-redesign, 7차 시안).
// A topic groups the tasks of one subject. What is understood about it comes from the topic's context layer on the server (docs/plan/ORCH_CONTEXT_PACK_20261208.md
// 5.1: L2 `understanding.md`, which a session folds at its closeout), read through `orch/topics` (see `TopicRecord`). Where the server has no such route yet,
// or no topic holds a task, a task is a topic of its own and its overview says it is not summed up yet: the screen works the same, with less to read.
// Every piece of work is a topic card of the same kind (a task the ledger puts under no topic, a runner on no task): nothing is drawn differently for not
// being grouped yet. What waits on the user (a decision, a new result) is placed inside the card of the topic it belongs to (buildTurns).
// Everything here is plain functions over the board, so it is tested without a screen (tests/orch-topics.test.mjs).
import type { Board, BoardRunner, OrchTask, TaskStep } from './store';

// What `orch/topics` answers (one per topic): the id of the topic's folder, the version of its understanding and who wrote it last, the text (Markdown:
// a `# title` line, free lines, then the sections `## Decided`, `## Learned`, `## Pitfalls`, `## Open`, `## Touched`; the sections `## Why`, `## Look` and
// `## Map` are read too when an overview writer adds them), how many closeouts wait to be folded into it, the earlier versions and the detail index.
export type TopicRecord = {
  id: string; title: string; version: number; updatedAt?: number; updatedBy?: string; understanding: string; taskIds?: string[]; pending?: number;
  versions?: { version: number; at: number; by: string }[]; details?: { id: string; at: number; title: string; line: string }[];
  // What finished results put in place since the last fold, oldest first: the lines "## Done" of the understanding gets next (topic-view.js).
  done?: { at: number; text: string }[];
  // When the topic was made (topic.json): a topic with no work that is older than NEW_TOPIC_MS is not new any more (emptiedTopic).
  createdAt?: number;
};

export type SubState = 'ask' | 'work' | 'wait' | 'done';
export const SUB_LABEL: Record<SubState, string> = { ask: '결정', work: '진행 중', wait: '대기', done: '끝남' };
export const SUB_ORDER: SubState[] = ['ask', 'work', 'wait', 'done'];
// One line of a topic's work: a task of the ledger, or a runner that has no task.
export type Sub = { key: string; task?: OrchTask; title: string; state: SubState; runners: BoardRunner[]; cost: number; line?: string; at: number;
  // The condition that gave `state` (subStand).
  why: string;
  // What each runner that worked on it spent (archived ones too), so a piece of work counts a runner once however many of its tasks it did.
  spent?: [string, number][] };
export type Topic = {
  id: string; title: string; record?: TopicRecord; subs: Sub[]; counts: Record<SubState, number>; asks: number;
  fresh: OrchTask[]; cost: number; rank: number; at: number;
  // What waits on the user in this topic, in the order it is shown (withTurns).
  turns: Turn[];
  // It has no work left because its finished tasks were removed (emptiedTopic), not because it is new: it folds with the finished ones (isTidy).
  emptied?: boolean;
};

const OPEN: OrchTask['status'][] = ['active', 'waiting'];
// A task that waits for the user's decision or for something the user does (ledger.js blocked_on): it is the user's turn, like a question.
const USER_WAITS = ['user_decision', 'user_action'];
// An open task that stands still with nothing to wait for (store.ts `idle`): the screens say 멈춤 where they would say 진행 중 or 대기.
export const stoppedTask = (task: OrchTask | undefined) => Boolean(task?.idle && OPEN.includes(task.status) && !task.following);
export const STOPPED = { label: '멈춤', line: '일하는 러너가 없어요, 오케스트레이터에게 알려요', tip: '일하는 러너도, 예약된 일도, 내게 온 질문도 없이 멈춰 있어요. 오케스트레이터에게 알리고, 그대로면 내 결정으로 올라와요' };
export const waitsOnUser = (task: OrchTask | undefined) => Boolean(task?.blockedOn && USER_WAITS.includes(task.blockedOn.kind) && OPEN.includes(task.status));
const asking = (runner: BoardRunner) => Boolean(runner.approvals || runner.asked || runner.status === 'attention');
const settledReport = (runner: BoardRunner) => runner.report?.status === 'done';

// A task on waiting for a stated reason other than an error (the user's answer, a time, someone else): a plain wait, whatever its runner's last report says
// ("blocked" is how a runner reports that it stopped for it).
export const plainWait = (task: OrchTask | undefined) => task?.status === 'waiting' && Boolean(task.blockedOn) && task.blockedOn!.kind !== 'error';

// Where one line of work stands, what waits on the user first: a question, work in progress, waiting, done. There is no state for trouble: a task that failed is
// closed (a result, which says it failed); a runner that reported a failure or a stop is still in progress until the orchestrator deals with it, and when nobody
// does ADE puts a decision before the user (blocked.js, the stuck check).
// The state and the condition that decided it, from the same branch: what the server's `board_cards` tool tells an agent is what the screen drew.
export type Stand = { state: SubState; why: string };
export function subStand(task: OrchTask | undefined, runners: BoardRunner[], asks = 0): Stand {
  const is = (state: SubState, why: string): Stand => ({ state, why }), id = (runner: BoardRunner) => runner.id.slice(0, 8);
  // A closed task stays as it closed, whatever its runner does next: a runner put on another task can stay listed on the old one (the ledger keeps who
  // worked on it), and its new work or question showed the finished line as 진행 중 or 내 결정 again.
  // A finished task the orchestrator is still taking up a word about (the user answered its question or wrote about the result) is in progress, not finished.
  if (task && !OPEN.includes(task.status) && !task.following) return is('done', `작업이 닫힘(${task.status})`);
  if (asks > 0) return is('ask', `러너의 물음·승인 ${asks}건이 답을 기다림`);
  const asker = runners.find(asking);
  if (asker) return is('ask', `러너 ${id(asker)}가 물음·승인을 기다림`);
  if (waitsOnUser(task)) return is('ask', `작업이 사용자를 기다림(blocked_on ${task!.blockedOn!.kind})`);
  if (task?.following) return is('work', '사용자의 말을 오케스트레이터가 아직 처리 중(following)');
  // Nothing moves it and its orchestrator left it so (the server's word, store.ts `idle`): it stands still, whatever a runner reported earlier. Seen: a runner's
  // "blocked" report from an hour before, long since answered, kept the task 진행 중 while every step was still to do and both runners rested.
  if (task?.idle) return is('wait', '아무것도 진행하지 않는 채 남음(idle)');
  const stopped = runners.find(runner => runner.report?.status === 'failed' || (runner.report?.status === 'blocked' && !plainWait(task)));
  if (stopped) return is('work', `러너 ${id(stopped)}의 마지막 보고가 ${stopped.report!.status}`);
  const busy = runners.find(runner => runner.status === 'working');
  if (busy) return is('work', `러너 ${id(busy)}가 턴 진행 중`);
  if (runners.length && runners.every(settledReport)) return is('done', `붙은 러너 ${runners.length}개가 모두 done 보고`);
  if (!task) return runners.some(runner => runner.state === 'live') ? is('wait', '작업 없는 러너의 세션이 살아 있음(live)') : is('done', '작업 없는 러너가 쉼');
  return is('wait', task.blockedOn ? `작업이 대기 중(blocked_on ${task.blockedOn.kind})` : `열린 작업(${task.status})인데 일하는 러너가 없음`);
}
export const subState = (task: OrchTask | undefined, runners: BoardRunner[], asks = 0): SubState => subStand(task, runners, asks).state;

// The topic a task belongs to: the one the ledger names, else the one whose record lists it, else its own.
const topicOf = (task: OrchTask, records: TopicRecord[]) => (task as OrchTask & { topicId?: string }).topicId ?? records.find(record => record.taskIds?.includes(task.id))?.id ?? `t:${task.id}`;

export type BuildOptions = {
  // How many questions wait on each runner (the inbox's cards).
  asks?: ReadonlyMap<string, number>;
  // When the user last looked at each topic's results (a topic never opened counts from `base`), and the results the user said they checked one by one.
  seen?: Readonly<Record<string, number>>; base?: number; acked?: ReadonlySet<string>; reopened?: ReadonlySet<string>;
  // The finished tasks the server counts as not looked at (the board's `unread`, one record for every window and the phone). When given, it decides what is new
  // and the four above are not used; they stay for a server that does not send it.
  unread?: ReadonlySet<string> | null;
  // The time now (tests): a topic with no work is new only for NEW_TOPIC_MS after it was made.
  now?: number;
};
// How long a topic with no work at all counts as new (made for work that has not started yet) and stays among the live cards.
export const NEW_TOPIC_MS = 3_600_000;
// A topic with no work left that is not new: its finished tasks were removed (the user's 끝난 작업 모두 지우기, or the keep time), not yet to come.
// Seen on a real board: 29 of 36 cards were such topics, each a card saying only that it had no work, among the live ones.
export const emptiedTopic = (record: TopicRecord | undefined, now: number) => Boolean(record) && (record!.version > 0 || (record!.pending ?? 0) > 0 || Boolean(record!.done?.length) || (record!.createdAt !== undefined && now - record!.createdAt >= NEW_TOPIC_MS));
// What a piece of work cost: each runner once (one runner goes on through the tasks of the same work, so summing per task counted it again).
const costOf = (subs: Sub[]) => [...new Map(subs.flatMap(sub => sub.spent ?? [])).values()].reduce((sum, cost) => sum + cost, 0);
export function buildTopics(board: Board | null, records: TopicRecord[] = [], options: BuildOptions = {}): Topic[] {
  if (!board) return [];
  const byRunner = new Map(board.runners.map(runner => [runner.id, runner])), asks = options.asks ?? new Map<string, number>(), seen = options.seen ?? {}, base = options.base ?? 0, acked = options.acked ?? new Set<string>(), reopened = options.reopened ?? new Set<string>();
  const groups = new Map<string, { id: string; title: string; subs: Sub[] }>(), recordOf = new Map(records.map(record => [record.id, record]));
  const group = (id: string, title: string) => { let found = groups.get(id); if (!found) { found = { id, title, subs: [] }; groups.set(id, found); } return found; };
  const placed = new Set<string>();
  for (const task of board.tasks) {
    const id = topicOf(task, records), runners = task.runnerIds.map(runnerId => byRunner.get(runnerId)).filter((runner): runner is BoardRunner => Boolean(runner) && runner!.state !== 'archived');
    runners.forEach(runner => placed.add(runner.id));
    const live = task.runnerIds.map(runnerId => byRunner.get(runnerId)).filter((runner): runner is BoardRunner => Boolean(runner));
    const stand = subStand(task, runners, live.reduce((sum, runner) => sum + (asks.get(runner.id) ?? 0), 0));
    const last = runners.map(runner => runner.asked ?? runner.report?.summary ?? runner.lastLine).find(Boolean) ?? task.summary;
    group(id, recordOf.get(id)?.title ?? task.title).subs.push({ key: task.id, task, title: task.title, ...stand, runners, cost: live.reduce((sum, runner) => sum + runner.costUsd, 0), spent: live.map(runner => [runner.id, runner.costUsd]), line: last, at: task.updatedAt });
  }
  // A runner on no task that is still around, or still has something to say, is a piece of work of its own: a topic card like any other.
  const closedIds = new Set(board.tasks.filter(task => !OPEN.includes(task.status)).flatMap(task => task.runnerIds));
  for (const runner of board.runners) {
    if (runner.state === 'archived' || placed.has(runner.id) || (closedIds.has(runner.id) && runner.status !== 'working' && !asking(runner))) continue;
    group(`r:${runner.id}`, runner.title).subs.push({ key: `r:${runner.id}`, title: runner.title, ...subStand(undefined, [runner], asks.get(runner.id) ?? 0), runners: [runner], cost: runner.costUsd, spent: [[runner.id, runner.costUsd]], line: runner.asked ?? runner.report?.summary ?? runner.lastLine, at: runner.lastTurnAt ?? runner.startedAt });
  }
  for (const record of records) if (!groups.has(record.id)) group(record.id, record.title);
  const out = [...groups.values()].map<Topic>(raw => {
    const record = recordOf.get(raw.id), subs = raw.subs.sort((a, b) => SUB_ORDER.indexOf(a.state) - SUB_ORDER.indexOf(b.state) || b.at - a.at);
    const counts = Object.fromEntries(SUB_ORDER.map(state => [state, subs.filter(sub => sub.state === state).length])) as Record<SubState, number>;
    const since = seen[raw.id] ?? base, isNew = (task: OrchTask) => options.unread ? options.unread.has(task.id) : ((task.closedAt ?? task.updatedAt) > since || reopened.has(task.id)) && !acked.has(task.id);
    const fresh = subs.flatMap(sub => sub.task && (sub.task.status === 'done' || sub.task.status === 'failed') && !sub.task.following && isNew(sub.task) ? [sub.task] : []);
    const rank = counts.ask ? 0 : fresh.length ? 2 : counts.work ? 3 : counts.wait ? 4 : 5;
    return { id: raw.id, title: raw.title, record, subs, counts, asks: counts.ask, fresh, cost: costOf(subs), rank, at: Math.max(0, ...subs.map(sub => sub.at), record?.updatedAt ?? 0), turns: [], ...(!subs.length && emptiedTopic(record, options.now ?? Date.now()) && { emptied: true }) };
  });
  // What waits on the user first, then trouble, then what is new, then what is running; inside a rank, the latest first.
  return out.sort((a, b) => a.rank - b.rank || b.at - a.at);
}

// ---- what waits on the user (내 차례): decisions and new results, each inside the card of its topic ----
// A decision is a card of the inbox (a question, an approval, a request of the orchestrator, a task's wait for the user); a new result is a finished task (one that did not get done too: its summary and what was not verified say what is missing) the user has not checked yet: a card that opens in place to its summary,
// what to check, what was not verified and its evidence, as a decision does, until the user checks it (확인하고 치우기). Checked, it goes out of sight with the
// rest of the finished work ("끝난 작업", 결과물's 확인한 결과). (PR #520 had turned it into a link to the 결과물 tab, reading "closed work out of sight" as
// "unchecked results too"; the user wants them whole where the decisions are.) One that belongs to no topic (an
// orchestrator's own question) sits above the cards, in the same shape.
export type TurnKind = 'ask' | 'review';
export type Turn = { key: string; t: TurnKind; topicId: string | null; since?: number; ask?: string; approval?: string; runnerId?: string; sub?: Sub; task?: OrchTask; later: boolean;
  // A result the user has already looked at (the 결과물 tab lists those too).
  done?: boolean;
  // An earlier result of a task that opened again (resultsOf): read only, it is not checked or removed on its own; what it was asked then.
  past?: boolean; asked?: string };
// The inbox as this needs it: where each card comes from and what it is about (inbox.js placeOf).
export type TurnAsk = { id: string; kind?: string; runnerId: string | null; taskId?: string; topicId?: string; at: number };
export type TurnApproval = { id: string; runnerId: string; taskId?: string; topicId?: string; at?: number };
const TIER: Record<TurnKind, number> = { ask: 0, review: 1 };
// The topic a card belongs to: the one the server names when it is on the screen, else the one holding its task, else the one holding its runner.
export function placeOf(topics: readonly Topic[], where: { topicId?: string; taskId?: string; runnerId?: string | null }): string | null {
  if (where.topicId && topics.some(topic => topic.id === where.topicId)) return where.topicId;
  if (where.taskId) { const found = topics.find(topic => topic.subs.some(sub => sub.task?.id === where.taskId)); if (found) return found.id; }
  if (where.runnerId) { const found = topics.find(topic => topic.subs.some(sub => sub.runners.some(runner => runner.id === where.runnerId))); if (found) return found.id; }
  return null;
}
// Put off for later (나중에) goes below the rest; then decisions, new results; inside each, the one waiting longest first.
export function buildTurns(topics: readonly Topic[], asks: readonly TurnAsk[], approvals: readonly TurnApproval[], later: ReadonlySet<string> = new Set()): Turn[] {
  const out: Turn[] = [];
  for (const ask of asks) if (ask.kind !== 'notice') out.push({ key: `a:${ask.id}`, t: 'ask', topicId: placeOf(topics, ask), since: ask.at, ask: ask.id, ...(ask.runnerId && { runnerId: ask.runnerId }), later: false });
  for (const item of approvals) out.push({ key: `v:${item.id}`, t: 'ask', topicId: placeOf(topics, item), ...(item.at && { since: item.at }), approval: item.id, runnerId: item.runnerId, later: false });
  for (const topic of topics) {
    for (const task of topic.fresh) out.push({ key: `r:${task.id}`, t: 'review', topicId: topic.id, since: task.closedAt ?? task.updatedAt, task, later: false });
  }
  for (const turn of out) turn.later = later.has(turn.key);
  return out.map((turn, index) => [turn, index] as const)
    .sort(([a, i], [b, j]) => Number(a.later) - Number(b.later) || TIER[a.t] - TIER[b.t] || (a.since ?? Infinity) - (b.since ?? Infinity) || i - j).map(([turn]) => turn);
}
// The questions among the turns (not the new results), the ones put off ("나중에 보기") last, each group as `buildTurns` ordered it: the list at the side of the canvas (AskPanel.tsx).
export const asksOf = (turns: readonly Turn[]): Turn[] => turns.filter(turn => turn.t === 'ask').sort((a, b) => Number(a.later) - Number(b.later));
// A topic with nothing left for anyone (all its work done, nothing waits, nothing running, no result still unchecked): the lists fold it away under
// "끝난 작업" instead of keeping it among the live ones. Nothing is deleted; it comes back by itself when work or a question appears in it.
// A topic with no work at all folds too once it is not new (emptiedTopic): its finished tasks were removed.
// What keeps a topic among the live cards; null when it is folded away.
export function untidyWhy(topic: Topic): string | null {
  if (!topic.subs.length && !topic.emptied) return '작업이 아직 없는 새 주제';
  if (topic.fresh.length) return `확인 안 한 결과 ${topic.fresh.length}건`;
  if (topic.rank === 5) return null;
  if (topic.turns?.some(turn => !turn.later)) return '내 차례 항목이 있음';
  return topic.counts.work ? `진행 중인 일 ${topic.counts.work}건` : `대기·결정 중인 일 ${topic.counts.wait + topic.counts.ask}건`;
}
export const isTidy = (topic: Topic) => untidyWhy(topic) === null;
// A topic whose finished work has been removed (the keep time, or the user) and where nothing waits has nothing left to show as 끝난 작업: it leaves that list
// too, or the setting "remove after N days" leaves its name there for ever (seen: 28 of 34 rows). Its record (the overview and decisions) stays, the
// project screen still lists it, and it comes back when work or a question appears in it.
export const isCleared = (topic: Topic) => Boolean(topic.emptied) && !topic.turns.length;
export const finishedTopics = (topics: readonly Topic[]) => topics.filter(topic => isTidy(topic) && !isCleared(topic));
// The topics with their turns: what a card counts and where it stands come from what waits in it, so the card, its chips and the line above the composer agree.
export function withTurns(topics: readonly Topic[], turns: readonly Turn[]): Topic[] {
  const out = topics.map(topic => {
    const mine = turns.filter(turn => turn.topicId === topic.id), live = mine.filter(turn => !turn.later), first = live[0];
    const asks = mine.filter(turn => turn.t === 'ask').length;
    const rank = first ? TIER[first.t] : topic.fresh.length ? 2 : topic.counts.work ? 3 : topic.counts.wait || topic.counts.ask ? 4 : 5;
    return { ...topic, turns: mine, asks, rank, waited: first?.since ?? Infinity };
  });
  return out.sort((a, b) => a.rank - b.rank || a.waited - b.waited || b.at - a.at).map(({ waited: _waited, ...topic }) => topic);
}

// ---- the screen's inputs from what the server answers (topics-data.ts in a window, board-cards.js on the server: one reading for both) ----
// Until the records are read (or when reading them fails), the names and tasks the board carries stand in for them: a card is never titled by its first task.
export const knownRecords = (board: Board | null, records: TopicRecord[]): TopicRecord[] => records.length || !board?.topics?.length ? records : board.topics.map(topic => ({ id: topic.id, title: topic.title, version: 0, understanding: '', taskIds: topic.taskIds }));
type InboxAnswer = {
  asks: readonly { id: string; kind?: string; from: { kind: string; id?: string }; taskId?: string; topicId?: string; at: number }[];
  approvals: readonly { approval: { requestId: string }; runner: { id: string; taskId?: string; topicId?: string } }[];
};
// How many questions and approvals wait on each runner.
export function askedOf(inbox: InboxAnswer): Map<string, number> {
  const out = new Map<string, number>();
  for (const ask of inbox.asks) if (ask.from.kind === 'runner') out.set(ask.from.id!, (out.get(ask.from.id!) ?? 0) + 1);
  for (const item of inbox.approvals) out.set(item.runner.id, (out.get(item.runner.id) ?? 0) + 1);
  return out;
}
export const turnsOf = (topics: readonly Topic[], inbox: InboxAnswer, later: ReadonlySet<string> = new Set()) => buildTurns(topics,
  inbox.asks.map(ask => ({ id: ask.id, kind: ask.kind, runnerId: ask.from.kind === 'runner' ? ask.from.id! : null, taskId: ask.taskId, topicId: ask.topicId, at: ask.at })),
  inbox.approvals.map(item => ({ id: item.approval.requestId, runnerId: item.runner.id, taskId: item.runner.taskId, topicId: item.runner.topicId })), later);

// ---- the overview text: what the topic's understanding says, in the parts the overview shows ----
export type Brief = {
  def: string; why: string[]; look: string[]; decided: { text: string; by: 'me' | 'assumed' | null }[]; map: string[]; open: string[]; learned: string[]; pitfalls: string[];
  // `next`: what the topic does next, in the order the orchestrator set (## Next); empty when it wrote none (the 작업 tab says so, it invents no order).
  next: string[]; empty: boolean;
  // `done`: what is in place, oldest first (## Done, one dated line per finished result: topics.js mergeDone); `at` is its day (YYYY-MM-DD) when the line has one.
  done: { at?: string; text: string }[];
};
// A list item: a bullet, or a numbered line ("1. …", as ## Next is written).
const ITEM = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/;
const bullets = (text: string) => text.split('\n').map(line => ITEM.exec(line)?.[1]?.trim()).filter((line): line is string => Boolean(line));
const BY_ME = /\s*\((?:the user said so|사용자[^)]*)\)\s*$/i, BY_GUESS = /\s*\((?:assumed|가정[^)]*)\)\s*$/i;
const SECTIONS: Record<string, keyof Brief | 'touched'> = { done: 'done', why: 'why', look: 'look', map: 'map', decided: 'decided', learned: 'learned', pitfalls: 'pitfalls', open: 'open', next: 'next', touched: 'touched' };
export function parseBrief(text: string): Brief {
  const out: Brief = { def: '', why: [], look: [], decided: [], map: [], open: [], learned: [], pitfalls: [], next: [], done: [], empty: true }, touched: string[] = [];
  const parts = String(text ?? '').replace(/\r\n?/g, '\n').split(/\n(?=## )/), head: string[] = [];
  for (const part of parts) {
    const match = /^## (\w+)[ \t]*\n?([\s\S]*)$/.exec(part), field = match ? SECTIONS[match[1]!.toLowerCase()] : undefined;
    if (!match || !field) { head.push(part.replace(/^# .*\n?/, '').trim()); continue; }
    const body = match[2] ?? '';
    // A line under a known heading that is no bullet is somebody's own words: the overview keeps it with the free lines.
    const own = body.split('\n').filter(line => line.trim() && !ITEM.test(line)).join('\n');
    if (own) head.push(own);
    const list = bullets(body);
    if (field === 'decided') out.decided = list.map(line => {
      const mine = line.match(BY_ME), guess = line.match(BY_GUESS), cut = mine ?? guess;
      return { text: cut ? line.slice(0, cut.index).trim() : line, by: mine ? 'me' : guess ? 'assumed' : null };
    });
    else if (field === 'touched') touched.push(...list);
    else if (field === 'next') out.next = list;
    else if (field === 'done') out.done = list.map(line => { const day = /^(\d{4}-\d{2}-\d{2})\s+(.*)$/.exec(line); return day ? { at: day[1]!, text: day[2]! } : { text: line }; });
    else if (field === 'why' || field === 'look' || field === 'map' || field === 'open' || field === 'learned' || field === 'pitfalls') out[field] = list.length || field === 'open' || field === 'learned' || field === 'pitfalls' ? list : body.split(/\n{2,}/).map(item => item.trim()).filter(Boolean);
  }
  const free = head.filter(Boolean).join('\n\n').split(/\n{2,}/).map(item => item.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  // The first free line is the one-line definition (the summary's first line); the rest tells why.
  if (free.length) { out.def = free[0]!; if (!out.why.length) out.why = free.slice(1); }
  if (!out.map.length) out.map = touched;
  out.empty = !out.def && !out.why.length && !out.look.length && !out.decided.length && !out.map.length && !out.open.length && !out.done.length;
  return out;
}

// ---- small words ----
export const ago = (at: number, now = Date.now()) => {
  const min = Math.max(0, Math.floor((now - at) / 60000));
  return min < 1 ? '방금' : min < 60 ? `${min}분 전` : min < 1440 ? `${Math.floor(min / 60)}시간 전` : `${Math.floor(min / 1440)}일 전`;
};
export const markOf = (title: string) => (Array.from(title.trim())[0] ?? '·').toUpperCase();
// How a topic's work stands, in the words the cards use.
export const subSummary = (counts: Record<SubState, number>) => SUB_ORDER.filter(state => counts[state] > 0).map(state => `${SUB_LABEL[state]} ${counts[state]}`).join(', ');

// ---- what a row says without being opened ----
// Where a piece of work stands in its steps: the step it is on (the one marked doing, else the first still to do), its place and the count. None without one.
export function stepAt(task?: Pick<OrchTask, 'steps'>): { at: number; total: number; text: string } | null {
  const steps = task?.steps ?? [], doing = steps.findIndex(step => step.state === 'doing'), at = doing >= 0 ? doing : steps.findIndex(step => step.state === 'todo');
  return at < 0 ? null : { at: at + 1, total: steps.length, text: steps[at].text };
}
export const stepWords = (step: { at: number; total: number; text: string }) => `단계 ${step.at}/${step.total}, ${step.text}`;
// The newest report of a task, if it has one.
export const reportOf = (board: Pick<Board, 'reports'>, taskId: string) => board.reports.filter(item => item.taskId === taskId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
// The report of the result now on the card: the task's newest report that no earlier result of it named. A task that opened again (a merge after the
// work, a second try) keeps its earlier results with the report each one used (ledger.js archiveResult); that report tells the earlier round ("PR을
// 열었습니다", "빌드를 시작하지 못했습니다"), so its conclusion and pictures are not this result's (13 of 20 real results showed one, 5 of them saying
// the opposite of the newer summary).
export function currentReport(board: Pick<Board, 'reports'>, task: Pick<OrchTask, 'id'> & { results?: { report?: string }[] }) {
  const earlier = new Set((task.results ?? []).map(kept => kept.report).filter(Boolean));
  return board.reports.filter(item => item.taskId === task.id && !earlier.has(item.id)).sort((a, b) => b.updatedAt - a.updatedAt)[0];
}
// A result in one line: what is in place now (outcome), else this result's report conclusion, else the first sentence of its summary.
export function outcomeOf(board: Pick<Board, 'reports'>, task: Pick<OrchTask, 'id' | 'summary' | 'outcome' | 'results'>) {
  const line = task.outcome || currentReport(board, task)?.verdict;
  if (line) return line;
  const text = (task.summary ?? '').replace(/\s+/g, ' ').trim();
  return /^(.+?[.!?。])(?=\s|$)/.exec(text)?.[1] ?? text;
}
// What a result's card leaves out of what its worker wrote, because it tells the user nothing to act on (the task's own page still has every line):
// - "not done" lines that are only what the work was told not to do: no deploy, no release, no pre build, branches and worktrees kept, the tests not run
//   again after a merge ("배포·릴리스는 하지 않았습니다(요청대로)"). What could not be done ("못 …") always stays: it is a gap.
// - "to check" lines that only prove the worker's own step: a merge commit, a PR's MERGED state, git log ("PR #575 상태가 MERGED인지").
const ROUTINE_WHAT = /배포|릴리스|pre ?빌드|브랜치|워크트리|병합 (?:뒤|후)|deploy|release|branch|worktree/i;
const ROUTINE_NOT = /(?:(?<![가-힣])하|지우|삭제하|정리하|실행하|돌리)지\s?않|안\s?(?:함|했)|요청대로|지시대로|as (?:told|asked)|not (?:deleted|deployed|released)/i;
export const routineGap = (line: string) => ROUTINE_WHAT.test(line) && ROUTINE_NOT.test(line) && !/못/.test(line);
const PROOF = /\bMERGED\b|Merge pull request|병합 커밋|git log|master 기록|병합 시점(?:의)? 검사/i;
export const proofCheck = (line: string) => PROOF.test(line);
export const checkOf = (task: Pick<OrchTask, 'check'>) => task.check?.filter(line => !proofCheck(line));
export const gapsOf = (task: Pick<OrchTask, 'unverified'>) => task.unverified?.filter(line => !routineGap(line));
// A task's name as the user reads it: a follow-up the screen asked for ("「…」 결과(작업 5383d74c)에 대해 묻습니다: …") carries the asked task's id for the
// orchestrator; the name on a card does without it.
export const taskName = (title: string) => title.replace(/\s*\(작업 [0-9a-f]{6,}\)/g, '').trim();
// What the user still needs to do with a result, in the words of its line and card: how many things to check (or none), how many were not verified.
// Nothing for a result written before results said so (it is not "nothing to check": nobody said). Counted as the card shows them (checkOf, gapsOf).
export const resultCounts = (task: Pick<OrchTask, 'check' | 'unverified'>) => {
  const check = checkOf(task), gaps = gapsOf(task);
  return [...(check ? [check.length ? `확인할 것 ${check.length}` : '확인할 것 없음'] : []), ...(gaps?.length ? [`못 한 것 ${gaps.length}`] : [])];
};

// ---- one piece of work (작업 한 층, docs/plan/orchestration-redesign/WORK_ONE_LAYER.md) ----
// A card is one piece of work: the tasks the ledger keeps for it are read as one list of steps and one record of results in time order. More of the same work
// comes as steps at the end of that list (ledger.js addSteps: they carry the time they were added); a task that opened again keeps its earlier results.
export type WorkStep = TaskStep & { task: OrchTask; added?: number; seen?: boolean };
// `seen`: a finished (done or skipped) step, or any step of a task that is closed (a step left over on finished work will not be done). The ledger keeps it; the screens fold every one into a single "완료 N" line at once and leave it out of the counts,
// so the steps of work that went on and on (the same work gets more steps each time it opens again) never pile up.
export function stepsOf(topic: Pick<Topic, 'subs'>): WorkStep[] {
  const tasks = topic.subs.flatMap(sub => sub.task ? [sub.task] : []).sort((a, b) => a.createdAt - b.createdAt);
  // The first step of each batch added later says when it came (the mockup's "14:02 더함").
  // The user's review of a result (kind review) is not work of the task: it is the user's turn, shown with the result, not counted among the steps.
  return tasks.flatMap(task => task.steps.flatMap((step, index) => step.kind === 'review' ? [] : [{ ...step, task, ...(step.at && step.at !== task.steps[index - 1]?.at && { added: step.at }),
    ...((step.state === 'done' || step.state === 'skipped' || !OPEN.includes(task.status)) && { seen: true }) }]));
}
// The steps still in sight: the ones left to do (or being done).
export const roundOf = (steps: WorkStep[]) => steps.filter(step => !step.seen);
// Where the whole piece of work stands: the step on (doing, else the first to do) and how many are done.
export const workAt = (steps: WorkStep[]) => ({ now: stepAt({ steps }), done: steps.filter(step => step.state === 'done' || step.state === 'skipped').length, total: steps.length });
// Its results, newest first: each task's earlier results and its own when it is closed. An earlier result reads as the task did then (same card, its own words).
export type WorkResult = { key: string; task: OrchTask; at: number; past: boolean; asked?: string; report?: string };
export function resultsOf(topic: Pick<Topic, 'subs'>): WorkResult[] {
  const out: WorkResult[] = [];
  for (const task of topic.subs.flatMap(sub => sub.task ? [sub.task] : [])) {
    (task.results ?? []).forEach((kept, index) => out.push({ key: `${task.id}:${index}`, at: kept.at, past: true, ...(kept.asked && { asked: kept.asked }), ...(kept.report && { report: kept.report }),
      task: { ...task, status: kept.status, summary: kept.summary, outcome: kept.outcome, check: kept.check, unverified: kept.unverified, evidence: kept.evidence, links: kept.links, closedAt: kept.at, updatedAt: kept.at, runnerIds: kept.runnerIds ?? task.runnerIds, results: undefined } }));
    if (!OPEN.includes(task.status) && (task.summary || task.status !== 'cancelled')) out.push({ key: task.id, at: task.closedAt ?? task.updatedAt, past: false, task });
  }
  return out.sort((a, b) => b.at - a.at);
}
// A result's line in the record: its conclusion in one sentence. An earlier result reads the report it named then; the current one its newest report (outcomeOf);
// without a report, the first sentence of its summary, cut only when that sentence is itself long.
export function resultLine(board: Pick<Board, 'reports'>, result: WorkResult) {
  const verdict = result.past ? (result.report ? board.reports.find(item => item.id === result.report)?.verdict : undefined) : reportOf(board, result.task.id)?.verdict;
  const text = verdict || (/^(.+?[.!?。])(?=\s|$)/.exec((result.task.summary ?? '').replace(/\s+/g, ' ').trim())?.[1] ?? (result.task.summary ?? '').replace(/\s+/g, ' ').trim());
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}
const pad2 = (value: number) => String(value).padStart(2, '0');
export const dayOf = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`; };
export type DoneLine = { at?: string; text: string };
// What is in place, newest first: the lines of ## Done, then what finished since the last fold (the record's `done`, not folded in yet). A piece of work narrowed
// to one task, or one whose overview has no Done yet, reads its own results instead (the conclusion of each, its day).
export function doneLines(topic: Topic, brief: Brief, board: Pick<Board, 'reports'>, narrowed: boolean): DoneLine[] {
  const seen = new Set<string>(), out: DoneLine[] = [];
  const add = (line: DoneLine) => { const key = line.text.replace(/\s+/g, ' ').trim().toLowerCase(); if (!key || seen.has(key)) return; seen.add(key); out.push(line); };
  if (!narrowed) {
    for (const item of [...(topic.record?.done ?? [])].reverse()) add({ at: dayOf(item.at), text: item.text });
    for (const item of [...brief.done].reverse()) add(item);
  }
  if (!out.length) for (const result of resultsOf(topic)) if (result.task.status === 'done') add({ at: dayOf(result.at), text: resultLine(board, result) });
  return out;
}
// The runner on the piece of work now (the card's seat chip): the live one that worked last.
// The task a runner works on, among the topic's own.
export const seatTask = (topic: Pick<Topic, 'subs'>, runner: { taskId?: string }) => topic.subs.find(sub => sub.task && sub.task.id === runner.taskId)?.task;
export const seatOf = (topic: Pick<Topic, 'subs'>) => topic.subs.flatMap(sub => sub.runners).filter(runner => runner.state !== 'archived').sort((a, b) => (b.lastTurnAt ?? b.startedAt) - (a.lastTurnAt ?? a.startedAt))[0];
