// What the context work costs and saves (docs/plan/ORCH_CONTEXT_PACK_20261208.md 9 and 10.2, orchestration/stats.js): counts and ids read from the journal, the topics' counters and the
// runners; the first request of a new session (its cache read and write); signals when one of the doc's loss criteria is met. contextMode off collects nothing and shows nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { SIGNALS, baselineOf, breakIns, efficiencyOf, firstRequest, prefixOf, reworkOf } from '../apps/local-server/src/orchestration/stats.js';

const HOUR = 3_600_000;
const message = (usage, extra = {}) => ({ kind: 'message', role: 'assistant', blocks: [], usage, ...extra });
const journalOf = async (r, kind) => (await r.store.readJournal(r.entry.id)).filter(line => line.kind === kind);

test('the first request of a session: the first assistant message of its own, from the start of that session', () => {
  const events = [message({ input: 10, cacheRead: 90, cacheCreate: 0 }), { kind: 'divider', reason: 'swap' }, message({ input: 5, cacheRead: 100, cacheCreate: 5 }, { parentToolUseId: 'sub' }),
    { kind: 'message', role: 'user', blocks: [], usage: { input: 1, cacheRead: 1, cacheCreate: 1 } }, message({ input: 20, cacheRead: 600, cacheCreate: 380 }), message({ input: 1, cacheRead: 999, cacheCreate: 0 })];
  assert.deepEqual(firstRequest(events), { input: 10, read: 90, write: 0, hit: 0.9 });
  assert.deepEqual(firstRequest(events, 1), { input: 20, read: 600, write: 380, hit: 0.6 }, 'after the swap: not the subagent, not the user');
  assert.equal(firstRequest([{ kind: 'user', text: 'hi' }]), null);
  assert.equal(firstRequest([message({ input: 0, cacheRead: 0, cacheCreate: 0 })]), null, 'nothing was read: no share to speak of');
});

test('the prefix a session starts from: its own tools, ADE\'s runner tools and the MCP servers set up in ADE, the Artifact tools, never plugins or claude.ai connectors', () => {
  const base = ['Bash', 'Read', 'mcp__orchestrator__task_done', 'mcp__agent_bus__send_message'], session = tools => [{ kind: 'session', tools }, message({ input: 1, cacheRead: 0, cacheCreate: 9 })];
  const plain = prefixOf(session(base), 'defs-1');
  assert.match(plain.prefix, /^[0-9a-f]{10}$/);
  assert.equal(plain.artifact, false);
  assert.deepEqual(prefixOf(session([...base, 'mcp__plugin_github_github__get_me']), 'defs-1'), plain, 'a plugin that connected late does not move it');
  assert.deepEqual(prefixOf(session([...base, 'mcp__claude_ai_Notion__notion-get-context']), 'defs-1'), plain, 'nor a claude.ai connector');
  assert.notEqual(prefixOf(session([...base, 'mcp__map_factory__map_factory_guide']), 'defs-1').prefix, plain.prefix, 'one more MCP server set up in ADE is another prefix');
  const art = prefixOf(session(['mcp__claude-artifacts__publish', ...base]), 'defs-1');
  assert.equal(art.artifact, true);
  assert.notEqual(art.prefix, plain.prefix);
  assert.notEqual(prefixOf(session(base), 'defs-2').prefix, plain.prefix, 'an app update that changes the runner tools is another prefix');
  assert.equal(prefixOf([message({ input: 1, cacheRead: 0, cacheCreate: 9 })]), null, 'no session event: not known');
});

test('the numbers: sessions, choices, mail, closeouts and each topic; the signals only where a criterion is met', () => {
  const now = 100 * HOUR, at = minutes => now - minutes * 60_000;
  const journal = [
    ...[0.71, 0.73, 0.2].map((hit, i) => ({ at: at(30 - i), kind: 'first_request', runner: `r${i}`, pack: true, tagIn: 'message', input: 10, read: hit * 1000, write: 1000 - hit * 1000, hit })),
    { at: at(50), kind: 'first_request', runner: 'plain', pack: false, hit: 0 },
    { at: at(40), kind: 'session_start', runner: 'r0', where: 'instructions' }, { at: at(39), kind: 'session_start', runner: 'r1', where: 'message' },
    { at: at(30), kind: 'choice', chose: 'continue', advice: 'fresh' }, { at: at(29), kind: 'choice', chose: 'fresh', advice: 'fresh' }, { at: at(28), kind: 'choice', chose: 'continue', advice: 'continue' },
    { at: at(20), kind: 'amend' }, { at: at(19), kind: 'amend_read', via: 'task_step', waitedMs: 1000 }, { at: at(18), kind: 'amend_read', via: 'steer', waitedMs: 3000 }, { at: at(17), kind: 'steer', why: 'amend-late' },
    { at: at(16), kind: 'closeout', none: false, detail: true }, { at: at(15), kind: 'closeout', none: true, auto: true },
    { at: at(10), kind: 'orch_swap', why: 'size' }, { at: at(9), kind: 'orch_swap', why: 'idle' }, { at: at(8), kind: 'orch_primer', chars: 4000 }, { at: at(7), kind: 'orch_first_request', hit: 0.5 }];
  const topic = { id: 'login', title: '로그인', version: 3, lines: [{ at: at(5), kind: 'fold', changed: true }, { at: at(4), kind: 'pack_unchanged' }, { at: at(3), kind: 'detail_lookup', hits: 2 }, { at: at(2), kind: 'detail_lookup', hits: 0 }] };
  const runners = [{ id: 'r0', topicId: 'login', costUsd: 0.4, turns: 2, first: { hit: 0.71 } }, { id: 'r1', topicId: 'login', costUsd: 0.1, turns: 1, first: { hit: 0.73 } }, { id: 'plain', costUsd: 9, turns: 1 }];
  const out = efficiencyOf({ journal, runners, topics: [topic], now });
  assert.deepEqual(out.sessions, { sessionHit: null, packed: 2, started: 3, firstRequests: 4, startHit: 0.547, startHitMin: 0.2, startWrite: 453, startInstructions: 1, startMessage: 1 });
  assert.deepEqual(out.choices, { continued: 2, fresh: 1, againstAdvice: 1 });
  assert.deepEqual(out.mail, { amended: 1, read: 2, viaStep: 1, viaTurn: 0, viaSteer: 1, viaStop: 0, steers: 1, framed: 1, waitMs: 2000 });
  assert.deepEqual(out.closeouts, { total: 2, none: 1, auto: 1, withDetail: 1 });
  assert.deepEqual(out.orchestrator, { swaps: 2, bySize: 1, byIdle: 1, primerChars: 4000, startHit: 0.5 });
  assert.deepEqual(out.topics, [{ id: 'login', title: '로그인', version: 3, runners: 2, costUsd: 0.5, turns: 3, startHit: 0.72, baselineUsd: null, costRatio: null, overlapping: 0, reportedRunners: 0, reopened: 0, reportedFiles: 0, endedAt: 0, folds: 1, unchanged: 1, edits: 0, reverts: 0, closeouts: 0, lookups: 2, emptyLookups: 1 }]);
  assert.deepEqual(out.signals, [], 'a good start, one steer, nothing rewritten: nothing to say');
  // The criteria: new sessions that do not read the shared prefix, steers that break in, a topic rewritten again and again, a topic the user keeps correcting.
  const bad = efficiencyOf({ now, runners, journal: Array.from({ length: SIGNALS.steersPerDay + 1 }, (_, i) => ({ at: at(60 + i), kind: 'steer' })),
    topics: [{ id: 'login', title: '로그인', version: 9, lines: [...Array.from({ length: SIGNALS.revisionsPerHour + 1 }, (_, i) => ({ at: at(i + 1), kind: 'fold', changed: true })), { at: at(70), kind: 'edit', by: 'user' }, { at: at(71), kind: 'revert', by: 'user' }] }, { id: 'quiet', title: '조용', version: 1, lines: [{ at: at(10), kind: 'edit', by: 'orchestrator' }, { at: at(11), kind: 'edit', by: 'orchestrator' }] }] });
  assert.deepEqual(bad.signals.map(item => [item.id, item.topic]), [['steer', undefined], ['revisions', 'login'], ['user_edits', 'login']], 'low first requests alone are no signal');
  // The cache warning: first requests that read 0% although a runner of the same agent and model warmed the prefix within the hour; a cold start is no fault.
  const run = (id, startedAt, hit, extra = {}) => ({ id, agent: 'claude', model: 'haiku', startedAt, lastTurnAt: startedAt + 5 * 60_000, first: { hit, at: startedAt + 60_000, prefix: 'p1' }, ...extra });
  const warm = [run('a', at(100), 0), run('b', at(80), 0), run('c', at(60), 0)];
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: warm, topics: [] }).signals.map(item => item.id), ['start_cache'], 'b and c started within the hour after another one worked');
  assert.match(efficiencyOf({ now, journal: [], runners: warm, topics: [] }).signals[0].text, /2 new sessions in the last day read nothing/);
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: warm, topics: [] }).signals[0].data, { n: 2 }, 'the board words it from the numbers');
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: [run('a', at(300), 0), run('b', at(200), 0), run('c', at(100), 0)], topics: [] }).signals, [], 'each one started more than an hour after the last: all cold');
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: [run('a', at(100), 0), run('b', at(80), 0, { model: 'sonnet' }), run('c', at(60), 0, { agent: 'codex' })], topics: [] }).signals, [], 'another model or agent does not warm it');
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: [run('a', at(100), 0.5), run('b', at(80), 0.4), run('c', at(60), 0.3)], topics: [] }).signals, [], 'a low first request that read something is no signal');
  // Seen on the user's board: the first runner after an app update that changed the runner tools, and the first with the Artifact tools, have another prefix and nothing to read.
  const other = (id, startedAt, prefix) => run(id, startedAt, 0, { first: { hit: 0, at: startedAt + 60_000, prefix } });
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: [run('a', at(100), 0.4), other('b', at(80), 'artifact'), other('c', at(60), 'beta23')], topics: [] }).signals, [], 'another prefix does not warm it');
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: [run('a', at(100), 0.4), run('b', at(80), 0, { first: { hit: 0, at: at(79) } }), run('c', at(60), 0, { first: { hit: 0, at: at(59) } })], topics: [] }).signals, [], 'a first request recorded without its prefix is not judged');
  assert.deepEqual(efficiencyOf({ now, journal: [], runners: [run('a', at(26 * 60), 0), run('b', at(25 * 60 + 20), 0), run('c', at(25 * 60), 0)], topics: [] }).signals, [], 'older than a day: the warning goes away by itself');
  // Break-ins: the mailbox's late amendments are by design; only what skipped the mailbox warns, and what went in at once is one.
  const steer = (minutesAgo, why, runner = 'r', ms = 0) => ({ at: at(minutesAgo) + ms, kind: 'steer', runner, why });
  const late = [steer(90, 'amend-late', 'a'), steer(80, 'amend-late', 'b'), steer(70, 'amend-late', 'b'), steer(60, 'amend-late', 'c'), steer(50, 'amend-late', 'd'), steer(50, 'amend-late', 'd', 5), steer(40, 'amend-stop', 'e')];
  const calm = efficiencyOf({ now, journal: late, runners: [], topics: [] });
  assert.deepEqual(calm.signals, [], 'seven late amendments are no warning');
  assert.deepEqual([calm.mail.steers, calm.mail.framed], [6, 6], 'two lines written in the same instant are one break-in');
  const raw = efficiencyOf({ now, journal: [steer(90, 'send', 'a'), steer(80, 'send', 'a'), steer(70, 'notice', 'orchestrator'), steer(60, 'send', 'b'), steer(60, 'send', 'b', 3), ...late], runners: [], topics: [] });
  assert.deepEqual(raw.signals.map(item => [item.id, item.data]), [['steer', { n: 4, over: SIGNALS.steersPerDay }]]);
  assert.deepEqual(breakIns([steer(5, 'send', 'a'), steer(5, 'send', 'b')]).all, 2, 'two runners at once are two');
  // The session as a whole, the same measure as a chat: what the runners read over everything they took in.
  assert.equal(efficiencyOf({ now, journal: [], runners: [{ id: 'x', tokens: { input: 10, cacheRead: 970, cacheCreate: 20 } }, { id: 'y', tokens: { input: 0, cacheRead: 980, cacheCreate: 20 } }, { id: 'z' }], topics: [] }).sessions.sessionHit, 0.975);
  assert.equal(efficiencyOf({ now, journal: [{ at: at(1), kind: 'first_request', pack: true, hit: 0.1 }], runners: [], topics: [] }).signals.length, 0, 'too few starts to judge');
  assert.deepEqual(efficiencyOf({ now }).signals, [], 'nothing at all');
});

const MIN = 60_000;
const worker = (id, startedAt, extra = {}) => ({ id, topicId: 't', model: 'haiku', startedAt, lastTurnAt: startedAt + 2 * MIN, turns: 3, costUsd: 0.02, first: { input: 10, read: 0, write: 20_000 }, tokens: { input: 50, output: 2000, cacheRead: 300_000, cacheCreate: 40_000 }, ...extra });

test('the cost against one continued session: what a later runner would not have paid for its start, and what it would have carried; a cold gap costs a rewrite', () => {
  const warm = baselineOf([worker('a', 0), worker('b', 3 * MIN)]), cold = baselineOf([worker('a', 0), worker('b', 20 * MIN)]);
  assert.equal(warm.runners, 2);
  assert.ok(warm.ratio > 0 && warm.baselineUsd !== warm.actualUsd, 'an estimate of its own');
  assert.equal(warm.actualUsd, 0.04);
  assert.ok(cold.baselineUsd > warm.baselineUsd, 'the continued session would have rewritten the carried context');
  assert.ok(warm.ratio < 1 || warm.ratio > 1);
  assert.equal(baselineOf([worker('a', 0)]), null, 'one session: nothing to compare');
  assert.equal(baselineOf([worker('a', 0), worker('b', MIN, { model: 'gpt-x' })]), null, 'a model without a price is left out, leaving one');
  assert.equal(baselineOf([worker('a', 0), worker('b', MIN, { tokens: undefined })]), null);
  assert.equal(baselineOf([worker('a', 0), worker('b', MIN, { costUsd: 0 })]), null);
});

test('rework and overlap: the same files at the same time, and files opened again after being handed back', () => {
  const at = minutes => minutes * MIN, close = (runner, since, end, files) => ({ kind: 'closeout', topic: 't', runner, since: at(since), at: at(end), files });
  const out = reworkOf([close('a', 0, 10, ['x.js', 'y.js']), close('b', 5, 15, ['y.js', 'z.js']), close('c', 20, 30, ['x.js']), { kind: 'closeout', topic: 't', runner: 'd', at: 1 }, close('e', 0, 1, ['q.js'])]).get('t');
  assert.deepEqual(out, { runners: 4, overlapping: 2, files: 4, reopened: 1 });
  assert.equal(reworkOf([]).size, 0);
});

test('the signals: costs over the line for three topics in a row, and runners clashing over files', () => {
  const now = 100 * HOUR, topics = ['a', 'b', 'c'].map(id => ({ id, title: id, version: 1, lines: [] }));
  const runners = topics.flatMap((topic, i) => [worker(`${topic.id}1`, i * HOUR, { topicId: topic.id }), worker(`${topic.id}2`, i * HOUR + 3 * MIN, { topicId: topic.id, costUsd: 0.03, first: { input: 10, read: 0, write: 100_000 } })]);
  const out = efficiencyOf({ now, topics, runners, journal: [] });
  assert.ok(out.topics.every(topic => topic.costRatio > SIGNALS.costRatio), 'a second runner that paid for a large start the continued session would not have');
  assert.deepEqual(out.signals.map(item => item.id), ['cost_ratio']);
  assert.equal(out.cost.topics, 3);
  assert.ok(out.cost.ratio > SIGNALS.costRatio);
  assert.deepEqual(efficiencyOf({ now, topics: topics.slice(0, 2), runners, journal: [] }).signals, [], 'two topics are not three in a row');
  const clash = Array.from({ length: 6 }, (_, i) => ({ kind: 'closeout', topic: 'a', runner: `r${i}`, since: 0, at: 10 * MIN, files: ['same.js'] }));
  const merged = efficiencyOf({ now, topics, runners: [], journal: clash });
  assert.deepEqual(merged.merge, { runners: 6, overlapping: 6, overlapShare: 1, merges: 0, conflicts: 0, conflictShare: null });
  assert.deepEqual(merged.rework, { files: 1, reopened: 0, share: 0 });
  assert.deepEqual(merged.signals.map(item => item.id), ['merge']);
  const real = efficiencyOf({ now, topics, runners: [], journal: [...clash, ...Array.from({ length: 5 }, (_, i) => ({ kind: 'merge', conflict: i === 0 }))] });
  assert.deepEqual([real.merge.merges, real.merge.conflicts, real.merge.conflictShare], [5, 1, 0.2], 'a real merge result beats the proxy; 20% is not over 20%');
  assert.deepEqual(real.signals, []);
});

test('a runner\'s first request is recorded once, from its own record, and what is wrong reaches the overview; the board and the export carry all of it', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '앞단 작업', new_task: { title: '앞단', steps: ['시안'] } });
  const chat = r.chatAt('p-allowed', made.runner);
  chat.storedEvents().push({ kind: 'session', tools: ['Bash', 'mcp__orchestrator__task_done'] }, message({ input: 20, cacheRead: 700, cacheCreate: 280 }), message({ input: 1, cacheRead: 990, cacheCreate: 9 }));
  r.runners.onChatEvent('p-allowed', made.runner, { kind: 'result', status: 'success', costUsd: 0.1 });
  await r.until(async () => (await r.store.ledger(r.entry.id)).runners[0].first);
  const first = (await r.store.ledger(r.entry.id)).runners[0].first;
  assert.match(first.prefix, /^[0-9a-f]{10}$/, 'with the prefix it started from');
  assert.deepEqual(first, { input: 20, read: 700, write: 280, hit: 0.7, prefix: first.prefix, artifact: false, at: r.now() });
  const [line] = await journalOf(r, 'first_request');
  assert.deepEqual([line.runner, line.pack, line.hit, line.tagIn, line.prefix, line.artifact], [made.runner, true, 0.7, 'system', first.prefix, false]);
  r.runners.onChatEvent('p-allowed', made.runner, { kind: 'result', status: 'success', costUsd: 0.2 }); await r.settled();
  assert.equal((await journalOf(r, 'first_request')).length, 1, 'once');
  // Fine: the overview carries nothing, the board carries the numbers.
  assert.equal((await r.call('overview')).efficiency, undefined);
  const board = await r.ledger.board(r.entry.id);
  assert.equal(board.efficiency.sessions.firstRequests, 1);
  assert.equal(board.efficiency.topics[0].runners, 1);
  assert.deepEqual(board.efficiency.signals, []);
  // Wrong: sessions that read nothing although a runner of the same agent and model had warmed the prefix just before; the orchestrator is told in its overview, once it is asked again.
  await r.store.mutate(r.entry.id, draft => { const t = r.now(); draft.runners.push(...['w0', 'w1', 'w2'].map((id, i) => ({ id, agent: 'zz', root: '/x', cwd: '/x', title: id, task: id, state: 'done', turns: 1, startedAt: t - 3000 + i * 1000, lastTurnAt: t - 2500 + i * 1000, first: { hit: 0, at: t - 2900 + i * 1000, prefix: 'p1' } }))); });
  for (let i = 0; i < 3; i++) await r.store.journal(r.entry.id, { kind: 'first_request', runner: `x${i}`, pack: true, input: 900, read: 50, write: 50, hit: 0.05 });
  r.tick(11_000);
  const seen = (await r.call('overview')).efficiency;
  assert.deepEqual(seen.signals.map(item => item.id), ['start_cache']);
  assert.equal((await r.runners.efficiency(r.entry.id, { fresh: true })).sessions.firstRequests, 4);
});

test('the first request of the session ADE swapped in is recorded once', async t => {
  const r = await orchRig(t);
  await r.store.mutate(r.entry.id, draft => { draft.thin = { at: r.now(), since: r.now() - 1 }; });
  r.chat.storedEvents().push(message({ input: 1, cacheRead: 5, cacheCreate: 1 }), { kind: 'divider', reason: 'swap' }, message({ input: 100, cacheRead: 300, cacheCreate: 100 }));
  r.runners.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.until(async () => (await r.store.ledger(r.entry.id)).thin.first);
  assert.deepEqual((await r.store.ledger(r.entry.id)).thin.first, { input: 100, read: 300, write: 100, hit: 0.6, at: r.now() });
  assert.deepEqual((await journalOf(r, 'orch_first_request')).map(line => line.hit), [0.6]);
  r.runners.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' }); await r.settled();
  assert.equal((await journalOf(r, 'orch_first_request')).length, 1);
});

test('contextMode off: nothing recorded, nothing on the board, nothing in the overview', async t => {
  const r = await orchRig(t, { contextMode: 'off' });
  const made = await r.call('runner_start', { project: r.allowed, task: '앞단 작업' });
  const chat = r.chatAt('p-allowed', made.runner);
  chat.storedEvents().push(message({ input: 20, cacheRead: 700, cacheCreate: 280 }));
  r.runners.onChatEvent('p-allowed', made.runner, { kind: 'result', status: 'success', costUsd: 0.1 }); await r.settled();
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].first, undefined);
  assert.deepEqual(await journalOf(r, 'first_request'), []);
  assert.equal((await r.ledger.board(r.entry.id)).efficiency, undefined);
  assert.equal((await r.call('overview')).efficiency, undefined);
});
