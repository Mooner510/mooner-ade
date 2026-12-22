// Work an orchestrator put off (docs/ORCHESTRATOR.md, "예약"): a runner to start or a message to send at a time or when a plan window resets. ADE runs
// it, also when its time passed while ADE was closed; the user cancels a job or runs it now.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { QUEUE, createQueue } from '../apps/local-server/src/orchestration/queue.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { orchNotice } from '../apps/web/src/orchestration/notify.ts';
import { orchRig } from './orchestration-helpers.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const iso = at => new Date(at).toISOString();
const start = (r, extra = {}) => ({ action: 'runner_start', args: { project: r.allowed, task: '밤에 할 일' }, note: '테스트 전체 실행', ...extra });
const runnersOf = async r => (await r.store.ledger(r.entry.id)).runners;
const saved = async r => JSON.parse(await fs.readFile(path.join(r.data, 'orchestration', 'queue.json'), 'utf8'));
const window = (r, percent, resetsIn) => ({ windows: [{ key: 'session', label: '5시간', percent, resetsAt: r.now() + resetsIn }, { key: 'weekly', label: '주간', percent: 20, resetsAt: r.now() + 90 * HOUR }] });

test('queue_add takes one way to say when and refuses what could never run', async t => {
  const r = await orchRig(t);
  assert.deepEqual(toolsFor('orchestrator').map(tool => tool.name).filter(name => name.startsWith('queue')), ['queue_add', 'queue_list', 'queue_cancel', 'queue_merge']);
  assert.equal(toolsFor('runner').some(tool => tool.name.startsWith('queue')), false);
  assert.match(ORCHESTRATOR_PROMPT, /queue_add/);
  for (const wrong of [start(r), start(r, { in_minutes: 5, at: iso(r.now() + HOUR) }), start(r, { in_minutes: 0 }), start(r, { at: 'tomorrow' }), start(r, { in_minutes: 5, note: '' }), start(r, { in_minutes: 5, action: 'runner_close' }), start(r, { in_minutes: 5, args: [] }),
    start(r, { in_minutes: (QUEUE.maxDays + 1) * 24 * 60 }), start(r, { when_reset: { agent: 'gpt' } }), start(r, { when_reset: { agent: 'claude', window: 'monthly' } })]) await assert.rejects(r.call('queue_add', wrong), { code: 'INVALID_INPUT' }, JSON.stringify(wrong));
  await assert.rejects(r.call('queue_add', start(r, { in_minutes: 5, args: { project: r.outside, task: '밖에서' } })), { code: 'FORBIDDEN' }, 'not one of its projects');
  await assert.rejects(r.call('queue_add', start(r, { in_minutes: 5, args: { project: r.allowed, task: '' } })), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('queue_add', { action: 'runner_send', args: { runner: 'nobody-here', message: '안녕' }, note: '없는 러너', in_minutes: 5 }), { code: 'NOT_FOUND' });
  await assert.rejects(r.call('queue_add', start(r, { when_reset: { agent: 'claude' } })), { code: 'NO_RESET_TIME' }, 'nothing is known about that window');
  assert.deepEqual(await r.call('queue_list'), { waiting: [], recent: [] });
  assert.equal(r.queueTimers.length, 0, 'nothing waits: no timer runs');

  for (let count = 0; count < QUEUE.waiting; count++) await r.call('queue_add', start(r, { in_minutes: 10 + count, note: `일 ${count}` }));
  await assert.rejects(r.call('queue_add', start(r, { in_minutes: 5 })), { code: 'QUEUE_LIMIT' });
  const second = await r.orchestrator('둘째');
  assert.equal(typeof (await second.call('queue_add', start(r, { in_minutes: 5 }))).job, 'string', 'the limit is each orchestrator\'s own');
  assert.equal((await second.call('queue_list')).waiting.length, 1, 'and each sees only its own');
});

test('a job runs at its time, tells its orchestrator, and shows on the board until then', async t => {
  const r = await orchRig(t);
  const made = await r.call('queue_add', start(r, { in_minutes: 30 }));
  assert.equal(made.due, iso(r.now() + 30 * MINUTE));
  assert.match(made.note, /also when this chat is asleep/);
  assert.deepEqual(r.queueTimers.map(timer => timer.ms), [QUEUE.checkMs], 'checked every minute while something waits (a computer that slept keeps no long timer)');
  const board = await r.route('orch/board', { id: r.entry.id });
  assert.deepEqual(board.queue, [{ id: made.job, status: 'waiting', dueAt: r.now() + 30 * MINUTE, tool: 'runner_start', target: r.allowed, note: '테스트 전체 실행' }]);
  assert.deepEqual((await r.call('queue_list')).waiting.map(item => [item.id, item.status, item.does, item.note]), [[made.job, 'waiting', 'start a runner in allowed', '테스트 전체 실행']]);

  await r.queue.tick();
  assert.equal((await runnersOf(r)).length, 0, 'not yet');
  r.tick(29 * MINUTE + 30_000);
  await r.queue.tick();
  assert.deepEqual(r.queueTimers.map(timer => timer.ms), [30_000], 'the last stretch is waited exactly');
  r.tick(30_000);
  await r.queue.tick();
  const [runner] = await runnersOf(r);
  assert.equal(runner.task, '밤에 할 일');
  assert.match(r.projectAt(r.allowed).chats.get(runner.id).sent[0].text, /밤에 할 일/);
  assert.equal(r.queueTimers.length, 0, 'nothing waits any more');
  assert.deepEqual((await r.route('orch/board', { id: r.entry.id })).queue, []);
  const listed = await r.call('queue_list');
  assert.deepEqual(listed.recent.map(item => [item.status, item.result]), [['done', { runner: runner.id }]]);
  await r.fire();
  assert.match(r.chat.sent.at(-1).text, /^\[ADE orchestration #tag-/);
  assert.match(r.chat.sent.at(-1).text, new RegExp(`the queued job "테스트 전체 실행" ran now: runner ${runner.id.slice(0, 8)} was started`));
  assert.deepEqual((await r.store.readJournal(r.entry.id)).filter(item => item.kind === 'queue').map(item => item.status), ['waiting', 'done']);

  // A message for a runner that exists, at a time.
  const later = await r.call('queue_add', { action: 'runner_send', args: { runner: runner.id.slice(0, 8), message: '이어서 정리' }, note: '정리 이어 하기', at: iso(r.now() + 2 * HOUR) });
  r.tick(2 * HOUR);
  await r.queue.tick();
  assert.match(r.projectAt(r.allowed).chats.get(runner.id).sent.at(-1).text, /이어서 정리/);
  assert.equal((await r.call('queue_list')).recent[0].id, later.job);
});

test('a job whose time passed while ADE was closed runs when it is open again', async t => {
  const r = await orchRig(t);
  const made = await r.call('queue_add', start(r, { in_minutes: 60 }));
  // ADE closes; a day later a new server reads the same file.
  r.tick(26 * HOUR);
  const next = createQueue(r.queueOptions);
  assert.equal((await runnersOf(r)).length, 0);
  await next.recover();
  const list = await runnersOf(r);
  assert.equal(list.length, 1, 'run at once, not at the next full hour');
  assert.deepEqual((await saved(r)).map(item => [item.id, item.status, item.ranAt]), [[made.job, 'done', r.now()]]);
  await next.recover();
  assert.equal((await runnersOf(r)).length, 1, 'and only once');

  // A file that is broken or holds something else is an empty queue, not a crash.
  await fs.writeFile(path.join(r.data, 'orchestration', 'queue.json'), '{"not": "a list"');
  const broken = createQueue(r.queueOptions);
  await broken.recover();
  assert.deepEqual(await broken.list(r.entry.id), { waiting: [], recent: [] });
});

test('a job that waits for a reset reads the window again when it is due', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', window(r, 100, 3 * HOUR));
  const made = await r.call('queue_add', start(r, { when_reset: { agent: 'claude' } }));
  assert.equal(made.due, iso(r.now() + 3 * HOUR + QUEUE.slackMs));
  assert.equal(made.waitsFor, 'claude:cli session reset');
  assert.deepEqual((await r.route('orch/board', { id: r.entry.id })).queue[0].cond, { agent: 'claude', account: 'cli', window: 'session' });

  // The reset moved (the provider's time was an estimate): the job moves with it and nothing is started.
  r.tick(3 * HOUR + QUEUE.slackMs);
  r.usage.set('claude:cli', window(r, 100, 20 * MINUTE));
  r.usageReads.length = 0;
  await r.queue.tick();
  assert.deepEqual(r.usageReads, [{ agent: 'claude', account: 'cli', force: true }], 'read fresh, not from the last reading');
  assert.equal((await runnersOf(r)).length, 0);
  assert.deepEqual((await saved(r)).map(item => [item.status, item.tries, item.dueAt]), [['waiting', 1, r.now() + 20 * MINUTE + QUEUE.slackMs]]);

  r.tick(20 * MINUTE + QUEUE.slackMs);
  r.usage.set('claude:cli', window(r, 3, 5 * HOUR));
  await r.queue.tick();
  assert.equal((await runnersOf(r)).length, 1);

  // A window that never comes back gives up after a few tries and says so.
  r.usage.set('codex:cli', window(r, 100, HOUR));
  await r.call('queue_add', start(r, { when_reset: { agent: 'codex', window: 'session' }, args: { project: r.allowed, task: '코덱스로', agent: 'codex' }, note: '코덱스 작업' }));
  for (let tries = 0; tries < QUEUE.tries; tries++) { r.tick(HOUR + QUEUE.slackMs); r.usage.set('codex:cli', window(r, 100, HOUR)); await r.queue.tick(); }
  const failed = (await saved(r)).find(item => item.note === '코덱스 작업');
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /still used up/);
  const event = r.changes.flat().find(item => item.kind === 'failed' && item.reason === 'queue');
  assert.deepEqual(orchNotice(event), { title: '오케 - 예약 실패', body: '코덱스 작업', sound: 'attention' });
  assert.equal((await r.route('orch/board', { id: r.entry.id })).queue[0].status, 'failed', 'a failed job stays on the board');
});

test('a full reading whose reset time has passed is read again without spending a try', async t => {
  // Seen (feedback #69): the reset came, but the reading still said 100% with the old reset time (a 429 serves the last good one). The job
  // read it every ten minutes, spent its six tries in 50 minutes, and failed "still used up" on a window that had room.
  const r = await orchRig(t);
  r.usage.set('claude:cli', window(r, 100, HOUR));
  await r.call('queue_add', start(r, { when_reset: { agent: 'claude' } }));
  r.tick(HOUR + QUEUE.slackMs);
  for (let reads = 0; reads < QUEUE.tries + 2; reads++) {
    r.usage.set('claude:cli', window(r, 100, -(QUEUE.slackMs + reads * QUEUE.staleMs))); // the same old reading, its reset behind us
    await r.queue.tick();
    const [item] = await saved(r);
    assert.deepEqual([item.status, item.tries, item.dueAt], ['waiting', 0, r.now() + QUEUE.staleMs], `read ${reads + 1}: waits a little, no try spent`);
    assert.equal((await runnersOf(r)).length, 0);
    r.tick(QUEUE.staleMs);
  }
  r.usage.set('claude:cli', window(r, 0, 5 * HOUR));
  await r.queue.tick();
  assert.equal((await runnersOf(r)).length, 1, 'the fresh reading came: it runs');

  // A reading stuck for hours past its reset counts as used up again (tries), so a job does not wait on it forever.
  r.usage.set('codex:cli', window(r, 100, HOUR));
  await r.call('queue_add', start(r, { when_reset: { agent: 'codex', window: 'session' }, args: { project: r.allowed, task: '코덱스로', agent: 'codex' }, note: '코덱스 작업' }));
  r.tick(HOUR + QUEUE.staleMaxMs);
  r.usage.set('codex:cli', window(r, 100, -QUEUE.staleMaxMs));
  await r.queue.tick();
  assert.equal((await saved(r)).find(item => item.note === '코덱스 작업').tries, 1);
});

test('the orchestrator and the user cancel a job; the user runs one now', async t => {
  const r = await orchRig(t);
  const a = await r.call('queue_add', start(r, { in_minutes: 60, note: '하나' })), b = await r.call('queue_add', start(r, { in_minutes: 90, note: '둘' }));
  r.usage.set('claude:cli', window(r, 100, 4 * HOUR));
  const c = await r.call('queue_add', start(r, { when_reset: { agent: 'claude' }, note: '셋' }));
  await assert.rejects(r.call('queue_cancel', { job: ' ' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('queue_cancel', { job: 'job' }), { code: 'NOT_FOUND' }, 'a start of under 4 characters names nothing');
  await assert.rejects(r.call('queue_cancel', { job: 'job-' }), { code: 'AMBIGUOUS' });
  await assert.rejects(r.call('queue_cancel', { job: 'nothing' }), { code: 'NOT_FOUND' });
  assert.deepEqual(await r.call('queue_cancel', { job: a.job }), { job: a.job, status: 'cancelled' });
  await assert.rejects(r.call('queue_cancel', { job: a.job }), { code: 'NOT_FOUND' }, 'no longer waiting');
  const second = await r.orchestrator('둘째');
  await assert.rejects(second.call('queue_cancel', { job: b.job }), { code: 'NOT_FOUND' }, 'another orchestrator\'s job');
  await assert.rejects(r.route('orch/queue/cancel', { id: second.entry.id, job: b.job }), { code: 'NOT_FOUND' });
  await assert.rejects(r.route('orch/queue/run', { id: r.entry.id, job: b.job }, { id: 'plugin' }), { code: 'FORBIDDEN' }, 'the window\'s own action');

  // The user cancels: the orchestrator is told, so it does not queue the same again.
  assert.deepEqual(await r.route('orch/queue/cancel', { id: r.entry.id, job: b.job }), {});
  await r.fire();
  assert.match(r.chat.sent.at(-1).text, /the user cancelled the queued job "둘"/);
  // The user runs one now: no waiting for its time, and no question about its window.
  // The user runs one now. The account is used up and credit is not allowed: the spending rule holds for the user's click too, and the job keeps waiting.
  await assert.rejects(r.route('orch/queue/run', { id: r.entry.id, job: c.job }), error => error.code === 'SPEND_LIMIT' && /예약은 그대로 둡니다/.test(error.message));
  assert.equal((await runnersOf(r)).length, 0);
  assert.deepEqual((await saved(r)).filter(item => item.id === c.job).map(item => [item.status, item.tries]), [['waiting', 0]]);
  // With something left it runs at once: no waiting for its time, and no question about its window.
  r.usage.set('claude:cli', window(r, 10, 4 * HOUR));
  assert.deepEqual(await r.route('orch/queue/run', { id: r.entry.id, job: c.job }), {});
  assert.equal((await runnersOf(r)).length, 1);
  await assert.rejects(r.route('orch/queue/run', { id: r.entry.id, job: c.job }), { code: 'NOT_FOUND' });
  assert.deepEqual((await r.call('queue_list')).waiting, []);
});

test('what stands in the way only for now moves a job on instead of failing it', async t => {
  const r = await orchRig(t, { maxActive: 1 });
  const busy = await r.call('runner_start', { project: r.allowed, task: '자리를 차지' });
  const job = await r.call('queue_add', start(r, { in_minutes: 5 }));
  r.tick(5 * MINUTE);
  await r.queue.tick();
  assert.deepEqual((await saved(r)).map(item => [item.status, item.tries, item.dueAt]), [['waiting', 1, r.now() + QUEUE.retryMs]], 'every runner slot is taken: tried again later');
  await assert.rejects(r.route('orch/queue/run', { id: r.entry.id, job: job.job }), error => error.code === 'RUNNER_LIMIT' && /러너가 상한만큼/.test(error.message));
  await r.call('runner_close', { runner: busy.runner });
  r.tick(QUEUE.retryMs);
  await r.queue.tick();
  assert.deepEqual((await runnersOf(r)).map(item => item.state), ['parked', 'live']);

  // It does not wait forever.
  await r.call('queue_add', start(r, { in_minutes: 5, note: '끝내 못 함' }));
  for (let tries = 0; tries < QUEUE.tries; tries++) { r.tick(QUEUE.retryMs); await r.queue.tick(); }
  const failed = (await saved(r)).find(item => item.note === '끝내 못 함');
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /runners are working and the limit is 1/);
});

test('a start that finds every runner place taken waits, and runs as soon as a place comes free', async t => {
  const r = await orchRig(t, { maxActive: 1 });
  const busy = await r.call('runner_start', { project: r.allowed, task: '자리를 차지', new_task: { title: '먼저 할 일' } });
  const waits = await r.call('runner_start', { project: r.allowed, task: '나중 일', new_task: { title: '나중 할 일', steps: ['고치기'] } });
  assert.equal(waits.queued, true, 'not a refusal the orchestrator has to work around');
  assert.match(waits.note, /ADE starts this one by itself as soon as a place is free/);
  let ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([ledger.runners.length, ledger.tasks.find(task => task.id === waits.task).status], [1, 'waiting'], 'the task is on the board, waiting');
  const [job] = await saved(r);
  assert.deepEqual([job.slot, job.action.args.task_id, job.action.args.new_task, job.note], [true, waits.task, undefined, '나중 할 일']);
  assert.equal((await r.queue.board(r.entry.id))[0].slot, true, 'the board says it waits for a place, not for a time');

  // The first runner reports done and its turn ends: it ends (its task closed), and the start that waited runs at once.
  const done = await r.runnerCall(r, busy.runner);
  await done('task_done', { check: [], summary: '끝냈습니다.' });
  r.runners.onChatEvent('p-allowed', busy.runner, { kind: 'result', status: 'success' });
  await r.until(async () => (await saved(r))[0].status === 'done');
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(ledger.runners.map(item => item.state), ['archived', 'live']);
  assert.deepEqual([ledger.tasks.find(task => task.id === waits.task).status, ledger.runners[1].taskId], ['active', waits.task]);
  assert.equal((await saved(r))[0].status, 'done');
  await r.settled(); await r.fire();
  assert.doesNotMatch(r.chat.sent.map(item => item.text).join('\n'), /queued job/, 'a start that only waited for a place is no news');

  // A runner that waits keeps waiting while no place is free, without using up its tries.
  await r.call('runner_start', { project: r.allowed, task: '셋째', title: '셋째' });
  for (let round = 0; round < QUEUE.tries + 2; round++) { r.tick(QUEUE.retryMs); await r.queue.tick(); }
  assert.equal((await saved(r)).find(item => item.note === '셋째').status, 'waiting');
});

test('a job that cannot run fails with its reason, and an orchestrator that is gone leaves nothing behind', async t => {
  const r = await orchRig(t);
  const runner = await r.call('runner_start', { project: r.allowed, task: '먼저' });
  const job = await r.call('queue_add', { action: 'runner_send', args: { runner: runner.runner, message: '내일 이어서' }, note: '이어 하기', in_minutes: 10 });
  await r.call('runner_close', { runner: runner.runner, archive: true });
  // An ended runner alone would be continued (lifecycle.js); one the user took back takes no more work.
  await r.store.mutate(r.entry.id, ledger => { ledger.runners.find(item => item.id === runner.runner).detached = true; });
  r.tick(10 * MINUTE);
  await r.queue.tick();
  const failed = (await saved(r)).find(item => item.id === job.job);
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /took this chat back/);
  await r.fire();
  assert.match(r.chat.sent.at(-1).text, /the queued job "이어 하기" \(send runner runner-1 a message\) could not run: The user took this chat back/);
  assert.ok(r.changes.flat().some(event => event.kind === 'failed' && event.reason === 'queue' && event.detail === '이어 하기'));

  // Archived: its jobs are cancelled when they come due. Deleted: they are removed.
  const second = await r.orchestrator('둘째');
  await second.call('queue_add', start(r, { in_minutes: 5, note: '보관될 일' }));
  await r.route('orch/update', { id: second.entry.id, archived: true });
  r.tick(5 * MINUTE);
  await r.queue.tick();
  assert.equal((await saved(r)).find(item => item.note === '보관될 일').status, 'cancelled');
  assert.equal((await r.store.ledger(second.entry.id)).runners.length, 0);
  await r.call('queue_add', start(r, { in_minutes: 5, note: '지워질 일' }));
  await r.route('orch/delete', { id: r.entry.id });
  assert.deepEqual((await saved(r)).map(item => item.orchId), [second.entry.id]);
  assert.equal(r.queueTimers.length, 0);
});

test('queue_merge puts two waiting starts of one project into one job without losing a requirement, and the board holds the work once', async t => {
  const r = await orchRig(t, { maxActive: 1 });
  await r.call('runner_start', { project: r.allowed, task: '자리를 차지', new_task: { title: '먼저 할 일' } });
  const first = await r.call('runner_start', { project: r.allowed, task: '로그인 버튼 색을 바꾼다', new_task: { title: '버튼 색', steps: ['색 바꾸기'] } });
  const second = await r.call('runner_start', { project: r.allowed, task: '로그인 버튼 글자를 키운다', new_task: { title: '버튼 글자', steps: ['글자 키우기', '색 바꾸기'] } });
  assert.deepEqual(second.similarJobs.map(item => item.job), [first.job], 'the queued start names the waiting start it may merge with');
  assert.match(second.note, /queue_merge/);
  await assert.rejects(r.call('queue_merge', { job: second.job, into_job: second.job }), { code: 'INVALID_INPUT' });
  const merged = await r.call('queue_merge', { job: second.job, into_job: first.job });
  assert.equal(merged.job, first.job);
  const jobs = await saved(r), kept = jobs.find(item => item.id === first.job), folded = jobs.find(item => item.id === second.job);
  assert.equal(folded.status, 'cancelled');
  assert.match(kept.action.args.task, /로그인 버튼 색을 바꾼다[\s\S]*로그인 버튼 글자를 키운다/, 'both requests are kept whole');
  const ledger = await r.store.ledger(r.entry.id), board = id => ledger.tasks.find(task => task.id === id);
  assert.deepEqual([board(second.task).status, board(first.task).steps.map(step => step.text)], ['cancelled', ['색 바꾸기', '글자 키우기']], 'the folded task is closed and its new steps moved over');
  assert.equal((await r.call('queue_list')).waiting.length, 1);
  await assert.rejects(r.call('queue_merge', { job: second.job, into_job: first.job }), { code: 'NOT_FOUND' }, 'a folded job cannot be merged again');
  assert.match(ORCHESTRATOR_PROMPT, /queue_merge/);
});


test('raising the number of runners starts the starts that wait for a place at once, from the tool and from the window', async t => {
  // (The ledger is read while it is waited for, not the queue file: a read of it while ADE writes it fails the rename on Windows.)
  const r = await orchRig(t, { maxActive: 1 });
  const count = async () => (await r.store.ledger(r.entry.id)).runners.length;
  const placed = async n => { await r.until(async () => await count() >= n); assert.equal(await count(), n); };
  await r.call('runner_start', { project: r.allowed, task: '자리를 차지', new_task: { title: '먼저' } });
  const waits = await r.call('runner_start', { project: r.allowed, task: '나중 일', new_task: { title: '나중 할 일' } });
  assert.equal(waits.queued, true);
  assert.equal(await count(), 1);
  // The orchestrator raised its own limit at the user's word: no ten minutes of waiting.
  await r.call('runner_limits', { max_active: 2 });
  await placed(2);

  // The user raises it in the orchestrator's settings: the same.
  const third = await r.call('runner_start', { project: r.allowed, task: '셋째 일', new_task: { title: '셋째' } });
  assert.equal(third.queued, true);
  await r.route('orch/config/set', { id: r.entry.id, config: { runners: { maxActive: 3, keepDays: 7 } } });
  await placed(3);
  // The start that was just placed is still writing its files: let it finish before the folder is removed.
  await r.settled();
});

test('raising the number of runners in the app-wide settings starts the starts that wait, for every orchestrator', async t => {
  const r = await orchRig(t, { maxActive: 1 });
  const count = async () => (await r.store.ledger(r.entry.id)).runners.length;
  await r.call('runner_start', { project: r.allowed, task: '자리를 차지', new_task: { title: '먼저' } });
  assert.equal((await r.call('runner_start', { project: r.allowed, task: '나중 일', new_task: { title: '나중 할 일' } })).queued, true);
  await r.route('orch/settings/set', { settings: { runners: { maxActive: 2, keepDays: 7 } } });
  await r.until(async () => await count() >= 2);
  assert.equal(await count(), 2);
  await r.settled();
});

test('while Orchestrator V1 is off (host.paused) a due job waits untouched and runs at the next tick once it is on', async t => {
  const r = await orchRig(t);
  let paused = true;
  r.queueOptions.host.paused = () => paused;
  const made = await r.call('queue_add', start(r, { in_minutes: 5 }));
  r.tick(10 * MINUTE);
  const timers = r.queueTimers.length;
  await r.queue.tick();
  assert.equal((await runnersOf(r)).length, 0, 'nothing starts');
  assert.equal(r.queueTimers.length, timers, 'and no new timer is set');
  assert.deepEqual((await saved(r)).map(item => [item.id, item.status]), [[made.job, 'waiting']], 'the job is kept as it was');
  paused = false;
  await r.queue.tick();
  assert.equal((await runnersOf(r)).length, 1, 'turned on: what came due runs');
});

test('the user runs a failed job again by hand (feedback #69)', async t => {
  const r = await orchRig(t);
  r.usage.set('claude:cli', window(r, 10, 4 * HOUR));
  const { job } = await r.call('queue_add', start(r, { in_minutes: 5 }));
  const file = path.join(r.data, 'orchestration', 'queue.json'), list = await saved(r);
  await fs.writeFile(file, JSON.stringify(list.map(item => item.id === job ? { ...item, status: 'failed', ranAt: r.now(), error: 'the session window is still used up' } : item)));
  assert.deepEqual(await r.route('orch/queue/run', { id: r.entry.id, job }), {});
  assert.equal((await runnersOf(r)).length, 1);
  assert.deepEqual((await saved(r)).map(item => item.status), ['done']);
});
