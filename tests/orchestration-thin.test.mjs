// The orchestrator's thin session (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.6, orchestration/thin.js): when its turn has ended and it is quiet and big (or quiet for long), ADE
// starts its next session in the same chat from what its records say, and what waits to be told to it is kept in its ledger so a restart does not lose it.
// contextMode off changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { THIN, changesSince, primerText, sessionBase, swapDue } from '../apps/local-server/src/orchestration/thin.js';

const MIN = 60_000;
const journalOf = async (r, kind) => (await r.store.readJournal(r.entry.id)).filter(line => line.kind === kind);
const said = (chat, text, at) => { chat.storedEvents().push({ kind: 'user', text, at }); (chat.asked ??= []).push({ text, at }); };

test('the rule: quiet, big or long idle, nothing waiting on the user, not twice in a row', () => {
  const at = 10_000_000, idle = tokens => ({ status: 'idle', contextTokens: tokens });
  assert.deepEqual(swapDue({ state: idle(THIN.maxTokens + 1), at, lastEventAt: at - MIN }), { why: 'size', tokens: THIN.maxTokens + 1 });
  assert.equal(swapDue({ state: idle(THIN.maxTokens), at, lastEventAt: at - MIN }), null, 'the limit itself is still fine');
  assert.deepEqual(swapDue({ state: idle(20_000), at, lastEventAt: at - THIN.idleMs }), { why: 'idle', tokens: 20_000, idleMin: 10 });
  assert.equal(swapDue({ state: idle(20_000), at, lastEventAt: at - THIN.idleMs + 1 }), null, 'not quiet long enough');
  assert.equal(swapDue({ state: idle(THIN.floorTokens - 1), at, lastEventAt: 1 }), null, 'a small conversation is not worth a new session');
  for (const status of ['working', 'attention']) assert.equal(swapDue({ state: { status, contextTokens: 900_000 }, at, lastEventAt: 1 }), null, status);
  assert.equal(swapDue({ state: { ...idle(900_000), liveTasks: [{}] }, at, lastEventAt: 1 }), null, 'a background task is still running');
  assert.equal(swapDue({ state: idle(900_000), at, lastEventAt: 1, asked: 1 }), null, 'the user has not answered its question');
  assert.equal(swapDue({ state: idle(900_000), at, lastEventAt: 1, lastSwapAt: at - THIN.gapMs + 1 }), null);
  assert.ok(swapDue({ state: idle(900_000), at, lastEventAt: 1, lastSwapAt: at - THIN.gapMs }));
  assert.equal(swapDue({ state: undefined, at }), null);
  assert.equal(swapDue({ state: { status: 'idle' }, at, lastEventAt: 1 }), null, 'no reading of its size, no guess');
});

// Seen: an orchestrator's session started at 61k tokens against a limit of 60k, so every session was swapped at its first quiet moment (134 times in two and a half days).
test('the size is what the conversation grew by since its session started, and a quiet one is swapped only when its cache has run out', () => {
  const at = 10_000_000, idle = (tokens, cache) => ({ status: 'idle', contextTokens: tokens, ...(cache && { cache }) }), base = 61_000;
  assert.equal(swapDue({ state: idle(69_000), at, lastEventAt: at - MIN, base }), null, 'it started at 61k: 8k more is not big');
  assert.equal(swapDue({ state: idle(base + THIN.maxTokens), at, lastEventAt: at - MIN, base }), null, 'the limit itself is still fine');
  assert.deepEqual(swapDue({ state: idle(base + THIN.maxTokens + 1), at, lastEventAt: at - MIN, base }), { why: 'size', tokens: base + THIN.maxTokens + 1 });
  for (const unknown of [undefined, 0, -5, NaN]) assert.deepEqual(swapDue({ state: idle(THIN.maxTokens + 1), at, lastEventAt: at - MIN, base: unknown }), { why: 'size', tokens: THIN.maxTokens + 1 }, `a start that is not known (${unknown}) counts as nothing`);
  // An hour's cache written 12 minutes ago is warm: going on reads it, a new session would write its start again.
  const hour = { at: at - 12 * MIN, ttl: 3600 }, five = { at: at - 12 * MIN, ttl: 300 };
  assert.equal(swapDue({ state: idle(40_000, hour), at, lastEventAt: at - 12 * MIN, base }), null, 'quiet for 12 minutes on a cache that lasts the hour');
  assert.deepEqual(swapDue({ state: idle(40_000, five), at, lastEventAt: at - 12 * MIN, base }), { why: 'idle', tokens: 40_000, idleMin: 12 }, 'a five minute cache has run out');
  assert.deepEqual(swapDue({ state: idle(40_000, { at: at - 61 * MIN, ttl: 3600 }), at, lastEventAt: at - 61 * MIN, base }), { why: 'idle', tokens: 40_000, idleMin: 61 }, 'and so has the hour');
  assert.deepEqual(swapDue({ state: idle(40_000), at, lastEventAt: at - 12 * MIN, base }), { why: 'idle', tokens: 40_000, idleMin: 12 }, 'no reading of the cache: the ten minutes decide');
  assert.ok(swapDue({ state: idle(base + THIN.maxTokens + 1, hour), at, lastEventAt: at - MIN, base }), 'a warm cache does not keep a conversation that grew big');
});

test('what a session started with is its first request after the last divider', () => {
  const said = (input, cacheRead, cacheCreate, more) => ({ kind: 'message', role: 'assistant', usage: { input, cacheRead, cacheCreate }, ...more });
  assert.equal(sessionBase([]), 0);
  assert.equal(sessionBase([{ kind: 'user', text: '시작' }]), 0, 'no request yet');
  assert.equal(sessionBase([{ kind: 'user' }, said(2, 25_000, 24_000), said(2, 49_000, 3_000)]), 49_002, 'the first request, not a later one');
  assert.equal(sessionBase([said(2, 25_000, 24_000), said(2, 80_000, 9_000), { kind: 'divider', reason: 'swap' }, { kind: 'user' }, said(2, 100, 50, { parentToolUseId: 'sub' }), said(3, 41_000, 20_000), said(2, 61_000, 500)]), 61_003, 'of the session after the swap, and not the request of a subagent');
  assert.equal(sessionBase([said(2, 25_000, 24_000), { kind: 'divider', reason: 'clear' }]), 0, 'a session that made no request yet');
});

test('what changed since the old session looked comes from the ledger and the journal, not from a queue', () => {
  const since = 1_000, at = 1_000 + 30 * MIN;
  const ledger = { runners: [
    { id: 'aaaaaaaa1', title: '앞단', state: 'live', report: { status: 'done', summary: '버튼을 바꿨다', at: since + 5 * MIN }, lastTurnAt: since + 5 * MIN },
    { id: 'bbbbbbbb2', title: '뒷단', state: 'live', lastTurnAt: since + 10 * MIN },
    { id: 'cccccccc3', title: '예전', state: 'live', lastTurnAt: since - 1, report: { status: 'done', summary: '오래전', at: since - 1 } },
    { id: 'dddddddd4', title: '치움', state: 'archived', lastTurnAt: since + MIN }
  ], asks: [
    { by: 'bbbbbbbb2', question: '어느 쪽?', state: 'open', at: since + 11 * MIN },
    { by: 'orchestrator', question: '시작할까요?', state: 'answered', answer: { text: '네' }, at: since - 5, closedAt: since + 20 * MIN }
  ] };
  const journal = [{ at: since + 2 * MIN, kind: 'limit_stop', rule: 'cost 5' }, { at: since - 5, kind: 'limit_stop', rule: 'old' }];
  const lines = changesSince({ ledger, journal, since, at });
  assert.equal(lines.length, 5, lines.join('\n'));
  assert.match(lines[0], /limit stopped runners: cost 5/);
  assert.match(lines[1], /runner aaaaaaaa "앞단" reported done: 버튼을 바꿨다/);
  assert.match(lines[2], /runner bbbbbbbb "뒷단" ended a turn 20 min ago/);
  assert.match(lines[3], /opened by runner bbbbbbbb: 어느 쪽\?/);
  assert.match(lines[4], /was answered: 시작할까요\? → 네/);
  assert.deepEqual(changesSince({ ledger, journal, since: undefined, at }), [], 'a session that never looked has nothing to compare with');
});

test('the text a new session starts from: the base, the work, now, what changed and the last words; the same input is the same text; it fits its size', () => {
  const overview = { orchestrator: { title: '로그인', access: 'manual', projects: ['/work/app'] }, limits: { maxActive: 4, live: 2, finish: 'commit and push', runnerDefault: { claude: 'sonnet' } },
    decisions: [{ text: '시안은 두 가지만' }], tasks: [{ id: 'task-1234-xyz', title: '로그인 화면', status: 'doing', steps: ['[x] 시안', '[~] 구현', '[ ] 시험'], runners: ['runner-aaaa'] }], closed: [{ title: '문서', status: 'done' }],
    runners: [{ id: 'runner-aaaa', title: '구현', agent: 'claude', project: 'app', state: 'live', status: 'working', flags: ['uncommitted'], taskId: 'task-1234-xyz', lastAnswer: '버튼 색을 바꾸는 중' }], topics: [{ id: 'login', title: '로그인', version: 2, sessions: 3, unfolded: 1 }] };
  const input = { tag: 'tag-O', overview, at: 5_000_000, since: 5_000_000 - 20 * MIN, changes: ['runner runner-a "구현" ended a turn 3 min ago'], users: [{ text: '버튼은 파란색으로' }, { text: '로그인부터 하자' }], answer: '구현 러너를 시작했습니다.' };
  const text = primerText(input);
  assert.equal(text, primerText(input), 'the same bytes');
  assert.ok(text.startsWith('[ADE orchestration #tag-O] ADE wrote this, not the user'));
  for (const part of ['"로그인", access manual', 'up to 4 at once, 2 live now', '- 시안은 두 가지만', 'task-123', '"로그인 화면" [doing] 1/3 steps, now: 구현', 'recently closed: "문서"', 'topic "로그인" (login): understanding v2, 3 sessions on it, 1 not folded yet',
    'runner-a "구현" claude in app: live/working [uncommitted] task task-123 — 버튼 색을 바꾸는 중', '## Since the old session last looked (20 min ago)', '> 버튼은 파란색으로', '> 로그인부터 하자', 'Your last answer: 구현 러너를 시작했습니다.']) assert.ok(text.includes(part), part);
  assert.ok(text.trimEnd().endsWith('---'), 'what came in now follows the text');
  assert.match(primerText({ overview: {} }), /nothing in the records changed[\s\S]*The user wrote nothing yet/);
  // Many tasks and runners: the lists give way, the base and the last words do not.
  const big = { ...overview, decisions: Array.from({ length: 40 }, (_, i) => ({ text: `결정 ${i} ${'가'.repeat(200)}` })), tasks: Array.from({ length: 60 }, (_, i) => ({ id: `task-${i}`.padEnd(12, '0'), title: `작업 ${i}`.padEnd(70, '나'), status: 'doing', steps: ['[x] a', '[ ] b'], summary: '다'.repeat(300) })),
    runners: Array.from({ length: 60 }, (_, i) => ({ id: `runner-${i}`.padEnd(12, '0'), title: `러너 ${i}`, agent: 'claude', project: 'app', state: 'live', status: 'idle', lastAnswer: '라'.repeat(900) })) };
  const fitted = primerText({ ...input, overview: big, changes: Array.from({ length: 60 }, (_, i) => `변화 ${i} ${'마'.repeat(150)}`) });
  assert.ok(fitted.length <= THIN.size, `${fitted.length}`);
  assert.ok(fitted.includes('> 버튼은 파란색으로') && fitted.includes('Your last answer:') && fitted.includes('"로그인", access manual'));
});

test('the primer lists the newest topics and says how many it left out', () => {
  const topics = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, title: `주제 ${i}`, version: 1, sessions: 1, unfolded: 0 }));
  const text = primerText({ overview: { topics }, users: [], at: 1_000, since: 0 });
  const listed = [...text.matchAll(/- topic "주제 (\d+)"/g)].map(match => Number(match[1]));
  assert.deepEqual(listed, [22, 23, 24, 25, 26, 27, 28, 29], 'the newest eight, oldest of them first');
  assert.match(text, /- and 22 older topics not listed here \(overview lists them\)/);
  assert.doesNotMatch(primerText({ overview: { topics: topics.slice(0, 3) }, users: [] }), /older topic/, 'nothing is left out, nothing is said');
});

test('the primer keeps the runners at work when the list is cut, names a runner\'s task as overview gives it, and says why a task waits or that nobody is on it', () => {
  // overview lists runners oldest first (the ledger's order) and names a runner's task `task`: 56 old parked ones, then the two that work now.
  const old = Array.from({ length: 56 }, (_, i) => ({ id: `parked-${String(i).padStart(2, '0')}`.padEnd(12, '0'), title: `옛 러너 ${i}`, agent: 'claude', project: 'app', state: 'parked', status: 'closed', task: `done-${i}` }));
  const working = [{ id: 'now-aaaa-0000', title: '작업 한 층', agent: 'claude', project: 'app', state: 'live', status: 'working', task: 'open-task-1' }, { id: 'now-bbbb-0000', title: '전수 조사', agent: 'claude', project: 'app', state: 'live', status: 'working', task: 'open-task-1' }];
  const tasks = [{ id: 'open-task-1', title: '쪼개기 기준', status: 'active', steps: [], runners: ['now-aaaa-0000', 'now-bbbb-0000'] }, { id: 'left-task-2', title: '되돌리기', status: 'active', steps: [], runners: [] },
    { id: 'wait-task-3', title: '병합', status: 'waiting', steps: [], runners: [], blocked_on: { kind: 'external', what: 'CI 결과', next_check: '2026-12-09T10:00:00.000Z' } }];
  const text = primerText({ overview: { tasks, runners: [...old, ...working] }, at: 1, since: 0 });
  assert.match(text, /now-aaaa "작업 한 층" claude in app: live\/working task open-tas/);
  assert.match(text, /now-bbbb "전수 조사"/);
  assert.match(text, /and 18 older runners on no open task, not listed here/);
  assert.ok(text.indexOf('now-aaaa') < text.indexOf('"옛 러너 55"'), 'the newest come first');
  assert.ok(!text.includes('"옛 러너 0"'), 'the oldest give way');
  assert.match(text, /"되돌리기" \[active\] — no runner on it/);
  assert.match(text, /"병합" \[waiting\] waits on external: CI 결과 \(next look 2026-12-09T10:00:00.000Z\)/);
});

test('a quiet, big orchestrator goes on in a new session of the same chat; the records say where it stood', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '앞단 작업', new_task: { title: '앞단', steps: ['시안', '구현'] } });
  await r.call('decision_log', { decision: '색은 파랑' });
  said(r.chat, '앞단부터 하자', r.now() - 3 * MIN); r.chat.storedEvents().push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '앞단 러너를 시작했습니다.' }], at: r.now() - 2 * MIN });
  // Not yet: small, then working, then a question waits.
  r.chat.contextTokens = 5_000; await r.runners.thinSessions(); assert.equal(r.chat.resets, undefined, 'too small');
  r.chat.contextTokens = 80_000; r.chat.work(); await r.runners.thinSessions(); assert.equal(r.chat.resets, undefined, 'it works');
  r.chat.rest();
  const asked = await r.call('ask_user', { question: '어느 시안?', task: 'none', summary: '근거 한 줄', options: ['가', '나'] });
  await r.runners.thinSessions(); assert.equal(r.chat.resets, undefined, 'the user has not answered');
  await r.inbox.answer(r.entry.id, asked.ask, ['가']);
  await r.runners.thinSessions();
  assert.deepEqual(r.chat.resets, [{ swap: true }], 'the swap, not a /clear');
  const thin = (await r.store.ledger(r.entry.id)).thin;
  assert.equal(thin.since, r.now() - 2 * MIN, 'it looked last when it wrote its last words');
  const [swap] = await journalOf(r, 'orch_swap');
  assert.deepEqual([swap.why, swap.tokens], ['size', 80_000]);
  r.tick(MIN); await r.runners.thinSessions(); assert.equal(r.chat.resets.length, 1, 'the new session is small and not twice in a row');
  // What the new session starts from.
  await r.runners.recover(); // a restart in between changes nothing about it
  const text = await r.runners.primer(r.entry.id, { tag: 'tag-O' });
  assert.match(text, /^\[ADE orchestration #tag-O\]/);
  assert.match(text, /색은 파랑/);
  assert.ok(text.includes(`"앞단" [`), 'the open task');
  assert.ok(text.includes(made.runner.slice(0, 8)), 'its runner');
  assert.match(text, /> 앞단부터 하자/);
  assert.match(text, /Your last answer: 앞단 러너를 시작했습니다\./);
  const [seen] = await journalOf(r, 'orch_primer');
  assert.equal(seen.chars, text.length);
});

test('a session that started big is not swapped for its start: only what it grew by counts, and a warm cache keeps a quiet one', async t => {
  const r = await orchRig(t);
  const request = (read, write) => r.chat.storedEvents().push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '봤습니다.' }], usage: { input: 2, cacheRead: read, cacheCreate: write }, at: r.now() });
  said(r.chat, '진행 상황은?', r.now()); request(41_000, 20_000); // the first request of its session: tools, instructions and the primer are 61k
  r.chat.contextTokens = 69_000; r.tick(6 * MIN);
  await r.runners.thinSessions(); assert.equal(r.chat.resets, undefined, '8k over its start: the next session would start at 61k again');
  r.chat.cache = { at: r.now() - 6 * MIN, ttl: 3600 }; r.tick(9 * MIN);
  await r.runners.thinSessions(); assert.equal(r.chat.resets, undefined, 'quiet for 15 minutes, its cache lasts the hour');
  r.chat.contextTokens = 61_002 + THIN.maxTokens + 1;
  await r.runners.thinSessions(); assert.deepEqual(r.chat.resets, [{ swap: true }], 'grown by more than the limit');
  // The new session starts as big; the rule reads its start from its own first request.
  r.tick(THIN.gapMs); request(41_000, 22_000); r.chat.contextTokens = 70_000; r.chat.cache = { at: r.now(), ttl: 3600 }; r.tick(THIN.gapMs);
  await r.runners.thinSessions(); assert.equal(r.chat.resets.length, 1, 'not again five minutes later');
  r.tick(60 * MIN); await r.runners.thinSessions(); assert.equal(r.chat.resets.length, 2, 'its cache ran out');
  assert.deepEqual((await journalOf(r, 'orch_swap')).map(line => line.why), ['size', 'idle']);
});

test('a notice that was not told when the server stopped is told when it starts; one that was told leaves the ledger', async t => {
  const r = await orchRig(t);
  const id = r.entry.id;
  r.runners.waker.note(id, 'runner-aaaa', 'runner runner-a "앞단" ended a turn');
  await r.until(async () => (await r.store.ledger(id)).notices?.lines.length === 1);
  assert.deepEqual((await r.store.ledger(id)).notices, { lines: [['runner-aaaa', 'runner runner-a "앞단" ended a turn']], held: 0 });
  // The server stops with it still waiting: the queue in memory is gone, the ledger kept it.
  r.runners.waker.forget(id);
  assert.equal(r.chat.sent.length, 0);
  await r.runners.recover();
  r.tick(5_000); await r.fire();
  await r.until(() => r.chat.sent.length === 1);
  assert.match(r.chat.sent[0].text, /^\[ADE orchestration #tag-/);
  assert.match(r.chat.sent[0].text, /- runner runner-a "앞단" ended a turn/);
  await r.until(async () => !(await r.store.ledger(id)).notices);
  assert.equal((await r.store.ledger(id)).notices, undefined, 'told: nothing left to keep');
  await r.runners.recover(); r.tick(5_000); await r.fire(); await r.settled();
  assert.equal(r.chat.sent.length, 1, 'and not told again');
});

test('contextMode off: no swap, no kept notice, nothing in the ledger', async t => {
  const r = await orchRig(t, { contextMode: 'off' });
  r.chat.contextTokens = 900_000; r.chat.storedEvents().push({ kind: 'user', text: '안녕', at: 1 });
  await r.runners.thinSessions();
  assert.equal(r.chat.resets, undefined);
  r.runners.waker.note(r.entry.id, 'runner-aaaa', '한 줄');
  await r.settled();
  const ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.notices, undefined);
  assert.equal(ledger.thin, undefined);
  assert.deepEqual(await journalOf(r, 'orch_swap'), []);
});

test('a changed model of a big, quiet orchestrator starts a new session from the records; a small one does not', async t => {
  const r = await orchRig(t);
  r.chat.contextTokens = 4_000;
  assert.equal(await r.runners.swapForModel(r.entry.id, r.chat), false, 'too small: the chat tells the CLI');
  assert.equal(r.chat.resets, undefined);
  r.chat.contextTokens = 120_000;
  assert.equal(await r.runners.swapForModel(r.entry.id, r.chat), true);
  assert.deepEqual(r.chat.resets, [{ swap: true }]);
  const [swap] = await journalOf(r, 'orch_swap');
  assert.deepEqual([swap.why, swap.tokens], ['model', 120_000]);
  assert.ok((await r.store.ledger(r.entry.id)).thin.at, 'the primer knows where the old session stood');
  r.chat.contextTokens = 120_000; r.chat.work();
  assert.equal(await r.runners.swapForModel(r.entry.id, r.chat), false, 'a turn is open: ADE does not cut it');
});

test('runner_start gives a Claude runner the Artifact tools only when asked', async t => {
  const r = await orchRig(t);
  const chatOf = made => r.projects.get('p-allowed').chats.get(made.runner);
  const plain = await r.call('runner_start', { project: r.allowed, task: 'artifact 로 결과를 보여줘' });
  assert.equal(chatOf(plain).artifact, undefined, 'the word in the task does nothing');
  const asked = await r.call('runner_start', { project: r.allowed, task: '페이지를 올려줘', artifact: true });
  assert.equal(chatOf(asked).artifact, true);
});

test('a quiet, big runner goes on in a new session of the same chat and folder; it starts from its task, steps and topic, not from its old conversation', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '로그인 화면 고치기', new_task: { title: '로그인 화면', steps: ['원인 찾기', '고치기'] } });
  const chat = r.projects.get('p-allowed').chats.get(made.runner);
  chat.answer('원인을 찾았습니다.');
  chat.contextTokens = 5_000; await r.runners.thinSessions(); assert.equal(chat.resets, undefined, 'too small');
  chat.contextTokens = 80_000; await r.runners.thinSessions();
  assert.deepEqual(chat.resets, [{ swap: true }], 'a swap, not a /clear');
  const runner = (await r.store.ledger(r.entry.id)).runners.find(item => item.id === made.runner);
  assert.equal(runner.swaps.count, 1, 'the board counts it');
  assert.deepEqual(runner.swaps.log.map(item => [item.why, item.tokens]), [['size', 80_000]], 'the runner box lists when and why');
  const onBoard = (await r.ledger.board(r.entry.id)).runners.find(item => item.id === made.runner);
  assert.deepEqual([onBoard.swaps, onBoard.lastSwap.tokens, onBoard.swapLog.map(item => item.why)], [1, 80_000, ['size']], 'the board carries it to the runner box, not only the orchestrator view');
  assert.equal(runner.state, 'live', 'the same runner goes on');
  const [swap] = await journalOf(r, 'runner_swap');
  assert.deepEqual([swap.runner, swap.why], [made.runner, 'size']);
  chat.contextTokens = 80_000; r.tick(MIN); await r.runners.thinSessions(); assert.equal(chat.resets.length, 1, 'not twice in a row');
  const text = await r.runners.primer(r.entry.id, { tag: 'tag-R', runnerChat: made.runner });
  assert.match(text, /^\[ADE started a new session of this chat/);
  assert.match(text, /로그인 화면 고치기/, 'its task as last given');
  assert.match(text, /원인 찾기/, 'its steps');
  assert.doesNotMatch(text, /ADE orchestration #/, 'not the orchestrator\'s primer');
  const [seen] = await journalOf(r, 'runner_primer');
  assert.equal(seen.chars, text.length);
});
