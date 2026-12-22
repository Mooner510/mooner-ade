// The board's contents (docs/ORCHESTRATOR.md): tasks with their steps and runners, what a runner reports with task_done, decisions. They live in
// the ledger and the journal, so an orchestrator reads them back with overview. The local server is replaced by chats that record what they get.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createReports } from '../apps/local-server/src/orchestration/reports.js';
import { aboveDefault, createRunners } from '../apps/local-server/src/orchestration/runners.js';
import { createInbox } from '../apps/local-server/src/orchestration/inbox.js';
import { createLedger, TASKS } from '../apps/local-server/src/orchestration/ledger.js';
import { orchestrationSettings, orchConfig } from '../apps/local-server/src/orchestration/settings.js';
import { ALWAYS_LOAD, callTool, toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { ORCHESTRATOR_PROMPT, RUNNER_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { formatMessage } from '../apps/desktop/builtin-plugins/agent-bus/bus.mjs';
import { orchNotice } from '../apps/web/src/orchestration/notify.ts';

async function rig(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-ledger-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const allowed = path.join(root, 'dev', 'allowed');
  await fs.mkdir(allowed, { recursive: true });
  let clock = 1_000_000, ids = 0;
  const settings = orchestrationSettings({ devFolders: [path.join(root, 'dev')], devFoldersSet: true, runners: { maxActive: 4, keepDays: 7 } });
  const store = createOrchStore({ root: path.join(root, 'data'), now: () => clock });
  const entry = await store.create({ title: '오케', agent: 'claude', config: orchConfig({ access: 'manual', projects: [allowed] }) });
  const projects = new Map(), timers = [], changes = [], opened = [], hooks = {};
  const fakeChat = (project, id, { agent }) => {
    const events = []; let role = '', orch = '', status = 'idle';
    const chat = { agent, sent: [], busTag: () => `tag-${id}`, role: () => role, orch: () => orch, setRole: async (next, owner) => { role = next; orch = owner; }, setCompactWindow: async value => { chat.compactWindow = value; }, setIdleCompact: async value => { chat.idleCompact = value; }, setWorktreeBase: async value => { chat.worktreeBase = value; },
      state: () => ({ status, model: 'haiku', effort: 'low', permissionMode: 'auto', cwd: project.root, sessionId: 's1', contextTokens: 1200, capabilities: { steer: true, permissionModes: ['default', 'auto'] } }),
      storedEvents: () => events, replay: () => ({ state: chat.state(), approvals: [] }), recentUserInstructions: () => [], rename: async () => {}, set: async () => {}, interrupt: async () => {}, close: async () => {},
      send: async (text, images, options = {}) => { chat.sent.push({ text, ...options }); },
      end(text, result = 'success') { events.push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], seq: events.length + 1, at: clock }); const event = { kind: 'result', status: result, costUsd: 0.25, seq: events.length + 1, at: clock }; events.push(event); return event; } };
    project.chats.set(id, chat);
    return chat;
  };
  const home = { id: 'home', root: path.join(root, 'home'), chats: new Map() }, orchChat = fakeChat(home, entry.chatId, { agent: 'claude' });
  projects.set('home', home);
  const chatAt = (projectId, chatId) => projects.get(projectId)?.chats.get(chatId), changed = events => changes.push(events ?? []);
  let inbox, ledger;
  const runners = createRunners({ store, now: () => clock, newId: () => `runner-${++ids}`.padEnd(12, '0'), setTimer: (run, ms) => { const timer = { run, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer: timer => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
    host: { settings: () => settings, project: async folder => { const id = `p-${path.basename(folder)}`; if (!projects.has(id)) projects.set(id, { id, root: folder, chats: new Map() }); return projects.get(id); },
      projectById: id => projects.get(id), chat: chatAt, openChat: async (project, id, options) => { opened.push(options); return project.chats.get(id) ?? fakeChat(project, id, options); }, closeChat: async (project, id) => { project.chats.delete(id); },
      orchestratorChat: async () => orchChat, account: async () => ({ account: 'cli', auth: 'login' }), events: async () => [], git: async () => hooks.git ?? null, message: formatMessage, changed,
      waiting: orchId => inbox.waiting(orchId), retired: (orchId, runnerId) => inbox.dropRunner(orchId, runnerId), findTask: (orchId, token) => ledger.find(orchId, token), addSteps: (orchId, taskId, list) => ledger.addSteps(orchId, taskId, list), linkTask: (orchId, taskId, runnerId, options) => ledger.link(orchId, taskId, runnerId, options), ledgerView: orchId => ledger.view(orchId),
      createTask: (orchId, args) => ledger.upsert(orchId, args), stepsText: (orchId, taskId) => ledger.stepsText(orchId, taskId), headOf: async () => hooks.startHead ?? null, lastWords: (orchId, runner, text) => hooks.lastWords?.(orchId, runner, text) } });
  inbox = createInbox({ store, now: () => clock, host: { chat: chatAt, orchestratorChat: async () => orchChat, runnerChat: (orchId, runnerId) => runners.chatOf(orchId, runnerId), changed, member: () => null } });
  ledger = createLedger({ store, now: () => clock, newId: () => `task-${++ids}`.padEnd(10, '0'), host: { runners: orchId => runners.brief(orchId), changed, markOf: async (who, since) => hooks.mark?.(who, since) ?? null } });
  const caller = { projectId: 'home', chatId: entry.chatId, role: 'orchestrator', orch: entry.id };
  const call = (name, args = {}, who = caller) => callTool(who, name, args).then(answer => answer.value);
  const fire = async () => { for (const timer of timers.splice(0)) await timer.run(); await new Promise(resolve => setImmediate(resolve)); };
  const settled = () => new Promise(resolve => setTimeout(resolve, 80));
  return { allowed, store, entry, runners, ledger, orchChat, call, fire, settled, changes, opened, hooks, notices: () => changes.flat(), projects, tick: ms => { clock += ms; },
    as: runnerId => ({ projectId: 'p-allowed', chatId: runnerId, role: 'runner', orch: entry.id }) };
}

test('the tools: tasks and decisions for an orchestrator, task_done for a runner', async t => {
  await rig(t);
  const names = role => toolsFor(role).map(tool => tool.name);
  for (const name of ['task_upsert', 'decision_log']) { assert.ok(names('orchestrator').includes(name), name); assert.ok(!names('runner').includes(name), name); }
  assert.ok(names('runner').includes('task_done')); assert.ok(!names('orchestrator').includes('task_done'));
  assert.ok(names('runner').includes('task_step')); assert.ok(!names('orchestrator').includes('task_step'));
  assert.match(ORCHESTRATOR_PROMPT, /new_task \{ title, steps \}[\s\S]*task_upsert[\s\S]*task_step[\s\S]*decision_log[\s\S]*overview gives the tasks and decisions back/);
  assert.match(ORCHESTRATOR_PROMPT, /Leave out what the user already knows[^\n]*orchestration, orchestrator/, 'titles do not repeat the mode the user is in');
  assert.match(ORCHESTRATOR_PROMPT, /never restate them/, 'a task does not repeat what the runner already gets');
  assert.match(RUNNER_PROMPT, /never cd into it/);
  assert.match(RUNNER_PROMPT, /\(task_step\)/);
  // A draft the user approves is read where they are (feedback #67), and a follow-up refreshes the result card (feedback #70).
  assert.match(ORCHESTRATOR_PROMPT, /goes in full on the card[^\n]*fenced block[^\n]*never the one place to read it/);
  assert.match(RUNNER_PROMPT, /draft awaiting the user's approval is the first block of the report/);
  assert.match(RUNNER_PROMPT, /ends with task_done again/);
  // What a chat uses every turn comes with the session instead of a tool search first.
  for (const [role, name] of [['orchestrator', 'runner_start'], ['orchestrator', 'overview'], ['runner', 'task_step'], ['runner', 'task_done']]) assert.deepEqual(toolsFor(role).find(tool => tool.name === name)._meta, { 'anthropic/alwaysLoad': true }, name);
  assert.equal(toolsFor('orchestrator').find(tool => tool.name === 'runner_limits')._meta, undefined, 'a rare one is still searched for');
  // Per role. The orchestrator loads what its turns call (runner_amend and runner_set were searched for 21 times in 954 turns) and searches for the rest; a runner's list is part of its cached start and stays as it was.
  const loaded = role => toolsFor(role).filter(tool => tool._meta?.['anthropic/alwaysLoad']).map(tool => tool.name).sort();
  // (this rig registers the ledger, runner and inbox tools; usage, queue_add and report_read belong to modules it leaves out)
  const registered = new Set(names('orchestrator'));
  assert.deepEqual(loaded('orchestrator'), ['ask_user', 'decision_log', 'overview', 'queue_add', 'report_read', 'runner_amend', 'runner_close', 'runner_read', 'runner_send', 'runner_set', 'runner_start', 'runner_stop', 'task_upsert', 'usage'].filter(name => registered.has(name)));
  assert.ok(['runner_amend', 'runner_set', 'ask_user'].every(name => loaded('orchestrator').includes(name)));
  const runnerHas = new Set(names('runner'));
  assert.deepEqual(loaded('runner'), ['ask_user', 'board_cards', 'claim', 'notes_read', 'release', 'report_block', 'task_done', 'task_step', 'topic_detail'].filter(name => runnerHas.has(name)));
  assert.ok(['task_done', 'task_step', 'ask_user'].every(name => loaded('runner').includes(name)));
  for (const name of ['report_publish', 'board_cards', 'notes_read', 'topic_detail', 'projects_find']) assert.ok(!ALWAYS_LOAD.orchestrator.has(name), `${name} is searched for when needed`);
  for (const name of ['board_cards', 'notes_read', 'topic_detail']) assert.ok(ALWAYS_LOAD.runner.has(name), `${name} stays loaded for a runner`);
  assert.match(RUNNER_PROMPT, /call task_done with a one-line summary/);
  // The prompts and the tools say the same thing once: a summary is one line everywhere (a longer one is refused), and a task is not "one per request".
  for (const prompt of [RUNNER_PROMPT, ORCHESTRATOR_PROMPT]) assert.doesNotMatch(prompt, /summary of a line or two|task_done with one or two lines/);
  const described = (role, name) => toolsFor(role).find(tool => tool.name === name).description;
  assert.doesNotMatch(described('orchestrator', 'task_upsert'), /one task per request of the user/);
  // A limit that refuses a call is written where the call is made (seen in real runs: "facts.sub" over 40 characters and more than 4 evidence blocks were refused 20 times).
  for (const [role, name] of [['orchestrator', 'task_upsert'], ['runner', 'task_done']]) assert.match(described(role, name), /label and value up to 24 characters, sub up to 40[\s\S]*1 to 6 block numbers/, name);
  assert.match(described('orchestrator', 'task_upsert'), /to-do list \(up to 30\)/);
  // The card's fields are written once, in ask_user; task_upsert keeps the numbers that refused calls and points to it, and says what a closed result holds in a line.
  assert.match(described('orchestrator', 'task_upsert'), /exactly as ask_user describes them/);
  assert.ok(described('orchestrator', 'task_upsert').length < described('runner', 'task_done').length + 1500, 'the orchestrator\'s text is the shorter one');
  assert.match(described('orchestrator', 'task_upsert'), /outcome: ONE line[\s\S]*check: what the user should look at[\s\S]*unverified:[\s\S]*evidence: \{ report, blocks \}/);
  assert.match(described('orchestrator', 'decision_log'), /up to 600 characters/);
  // One runner per repository: a runner never reaches into another one (measured: 117 of 120 commands started with cd in a runner that did three).
  assert.match(ORCHESTRATOR_PROMPT, /One runner works in one repository[^\n]*one runner per repository[^\n]*task_id for the others/);
  assert.match(RUNNER_PROMPT, /You work in this one repository[^\n]*never edit it\. Never make a git worktree yourself[^\n]*task_done/);
  assert.match(toolsFor('orchestrator').find(tool => tool.name === 'runner_start').description, /one runner in each, on the same task/);
  // Runners sharing a task leave each other's steps alone (measured: each marked the other repository's step skipped).
  assert.match(RUNNER_PROMPT, /Mark only the steps that are your work[^\n]*leave their steps as they are/);
  // A runner checks what it changed; the full suite is CI's (measured: a 9-minute full run and a 5-minute one in one runner).
  assert.match(ORCHESTRATOR_PROMPT, /never ask for the full test suite[^\n]*CI runs the full suite on the pull request[^\n]*screenshot only when the change shows on screen/);
  assert.match(RUNNER_PROMPT, /Check what you changed, not everything[^\n]*Leave the full test suite[^\n]*to CI on the pull request, even where the project's own rules ask for them/);
});

test('a task is made, kept current and closed; closing it is what the user is told', async t => {
  const r = await rig(t);
  await assert.rejects(r.call('task_upsert', { steps: ['a'] }), { code: 'INVALID_INPUT' }, 'a new task needs a title');
  await assert.rejects(r.call('task_upsert', { title: 'x', status: 'finished' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('task_upsert', { title: 'x', steps: [{ text: 'a', state: 'half' }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('task_upsert', { title: 'x', steps: Array.from({ length: TASKS.steps + 1 }, (_, at) => `s${at}`) }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('task_upsert', { task: 'nope-nope', status: 'done' }), { code: 'NOT_FOUND' });
  assert.equal((await r.store.ledger(r.entry.id)).tasks.length, 0, 'a refused call leaves nothing behind');

  const made = await r.call('task_upsert', { title: '로그인 버튼 정렬', steps: ['원인 찾기', { text: '고치기', state: 'doing' }, '스크린샷'] });
  assert.deepEqual([made.title, made.status, made.steps, made.runners], ['로그인 버튼 정렬', 'active', '0/3', []]);
  assert.deepEqual(r.notices(), [], 'a new task is no notification');
  const stepped = await r.call('task_upsert', { task: made.task.slice(0, 6), steps: [{ text: '원인 찾기', state: 'done' }, { text: '고치기', state: 'done' }, { text: '스크린샷', state: 'skipped' }] });
  assert.equal(stepped.steps, '3/3', 'the list is replaced as a whole; a skipped step counts as settled');
  assert.equal((await r.store.ledger(r.entry.id)).tasks[0].title, '로그인 버튼 정렬', 'what was not named stays');
  r.tick(5000);
  await r.call('task_upsert', { task: made.task, status: 'done', summary: '간격을 8px로 맞췄습니다.' });
  const task = (await r.store.ledger(r.entry.id)).tasks[0];
  assert.deepEqual([task.status, task.summary, task.closedAt], ['done', '간격을 8px로 맞췄습니다.', 1_005_000]);
  assert.deepEqual(r.notices(), [{ kind: 'done', orchId: r.entry.id, title: '오케', reason: 'done', detail: '로그인 버튼 정렬', taskId: task.id }], 'the notice names its task, so a click opens that result');
  assert.deepEqual(orchNotice(r.notices()[0]), { title: '오케 - 작업 완료', body: '로그인 버튼 정렬', sound: 'done' });
  r.changes.length = 0;
  await r.call('task_upsert', { task: made.task, summary: '간격을 8px로 맞췄습니다. 스크린샷 첨부.' });
  assert.deepEqual(r.notices(), [], 'told once: a change to a closed task is not a second notification');
  await r.call('task_upsert', { task: made.task, status: 'active' });
  assert.equal((await r.store.ledger(r.entry.id)).tasks[0].closedAt, undefined, 'reopened');

  const failed = await r.call('task_upsert', { title: '배포', status: 'failed', summary: '권한이 없습니다.' });
  assert.deepEqual(r.notices().at(-1), { kind: 'failed', orchId: r.entry.id, title: '오케', reason: 'task', detail: '배포: 권한이 없습니다.' });
  assert.deepEqual(orchNotice(r.notices().at(-1)), { title: '오케 - 작업 실패', body: '배포: 권한이 없습니다.', sound: 'attention' });
  assert.deepEqual((await r.store.readJournal(r.entry.id)).filter(item => item.kind === 'task').map(item => [item.title, item.status]), [['로그인 버튼 정렬', 'active'], ['로그인 버튼 정렬', 'done'], ['배포', 'failed']]);
  assert.equal(failed.status, 'failed');

  for (let at = 0; at < TASKS.open - 1; at++) await r.call('task_upsert', { title: `작업 ${at}` });
  await assert.rejects(r.call('task_upsert', { title: '하나 더' }), { code: 'TASK_LIMIT' });
});

test('a finished result says what to check and what was not verified, and shows what its summary points at', async t => {
  const r = await rig(t);
  const made = await r.call('task_upsert', { title: '설정 화면' });
  const one = await r.call('runner_start', { project: r.allowed, task: '설정 화면의 저장 버튼을 고쳐라', title: '설정 러너', task_id: made.task });
  const as = r.as(one.runner);
  await assert.rejects(r.call('task_done', { summary: '저장 버튼을 고쳤습니다.' }, as), { code: 'INVALID_INPUT', message: /"check"[^\n]*\[\] when there is nothing[^\n]*"unverified"/ }, 'a closing result must say what to check');
  await assert.rejects(r.call('task_done', { summary: '고쳤습니다.', check: '화면' }, as), { code: 'INVALID_INPUT' }, 'check is a list');
  await assert.rejects(r.call('task_done', { summary: '고쳤습니다.', check: ['가'.repeat(161)] }, as), { code: 'INVALID_INPUT' }, 'each line is short');
  await assert.rejects(r.call('task_done', { summary: '고쳤습니다.', check: ['a', 'b', 'c', 'd', 'e'] }, as), { code: 'INVALID_INPUT' }, 'up to four');
  // A summary that sends the user to a report, on a task that has one, must show it.
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.find(task => task.id === made.task).reportIds.push('rep-0001'); });
  await assert.rejects(r.call('task_done', { summary: '고쳤습니다. 자세한 건 보고서 참조.', check: ['저장 버튼'] }, as), { code: 'INVALID_INPUT', message: /sends the user to a report/ });
  const told = await r.call('task_done', { summary: '저장 버튼이 다시 저장해요. 자세한 건 보고서.', check: ['설정 화면에서 저장을 눌러 값이 남는지'], unverified: ['맥에서는 돌려 보지 않았어요'], evidence: { report: 'rep-0001', blocks: [2] } }, as);
  assert.equal(told.recorded, 'done');
  const task = (await r.store.ledger(r.entry.id)).tasks.find(item => item.id === made.task);
  assert.deepEqual([task.status, task.check, task.unverified, task.evidence], ['done', ['설정 화면에서 저장을 눌러 값이 남는지'], ['맥에서는 돌려 보지 않았어요'], { report: 'rep-0001', blocks: [2] }]);

  // A blocked report needs none of it; the orchestrator's own close carries the same fields.
  const other = await r.call('task_upsert', { title: '문서' });
  const two = await r.call('runner_start', { project: r.allowed, task: '문서를 고쳐라', title: '문서 러너', task_id: other.task });
  assert.equal((await r.call('task_done', { status: 'blocked', summary: '권한이 없습니다.' }, r.as(two.runner))).recorded, 'blocked');
  await r.call('task_upsert', { task: other.task, status: 'done', summary: '문서를 직접 고쳤어요.', check: [], unverified: ['링크 검사는 못 했어요'] });
  const closed = (await r.store.ledger(r.entry.id)).tasks.find(item => item.id === other.task);
  assert.deepEqual([closed.status, closed.check, closed.unverified], ['done', [], ['링크 검사는 못 했어요']]);
  await assert.rejects(r.call('task_upsert', { task: other.task, unverified: 'x' }), { code: 'INVALID_INPUT' });
  // A later check settled the point (feedback #70): [] clears it on the closed card; leaving it out keeps what is there.
  await r.call('task_upsert', { task: other.task, summary: '문서를 직접 고쳤어요. 링크도 확인했어요.' });
  assert.deepEqual((await r.store.ledger(r.entry.id)).tasks.find(item => item.id === other.task).unverified, ['링크 검사는 못 했어요']);
  await r.call('task_upsert', { task: other.task, unverified: [] });
  const settled = (await r.store.ledger(r.entry.id)).tasks.find(item => item.id === other.task);
  assert.deepEqual([settled.status, settled.unverified], ['done', undefined]);
});


test('a runner is put on a task as it starts, moves with new work, and its task_done is what its orchestrator is told', async t => {
  const r = await rig(t);
  const first = await r.call('task_upsert', { title: '로그인' }), second = await r.call('task_upsert', { title: '결제' });
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', task_id: 'no-such-task' }), { code: 'NOT_FOUND' });
  assert.equal((await r.store.ledger(r.entry.id)).runners.length, 0, 'the task is looked up before anything is started');
  const one = await r.call('runner_start', { project: r.allowed, task: '로그인 버튼을 고쳐라', title: '로그인 러너', task_id: first.task });
  assert.equal(one.task, first.task);
  let ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([ledger.tasks[0].runnerIds, ledger.tasks[1].runnerIds, ledger.runners[0].taskId], [[one.runner], [], first.task]);

  // The runner reports; nothing is sent for it. The turn's end carries the report, once.
  const chat = r.projects.get('p-allowed').chats.get(one.runner);
  await assert.rejects(r.call('task_done', {}, r.as(one.runner)), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('task_done', { check: [], summary: 'x', status: 'finished' }, r.as(one.runner)), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('task_done', { check: [], summary: 'x' }, r.as('not-a-runner')), { code: 'FORBIDDEN' });
  await assert.rejects(r.call('task_done', { check: [], summary: '가'.repeat(201) }, r.as(one.runner)), { code: 'INVALID_INPUT' }, 'a result is one line; the rest goes into the report');
  const told = await r.call('task_done', { check: [], summary: '간격을 "8px"로 맞추고 푸시했습니다.' }, r.as(one.runner));
  assert.equal(told.recorded, 'done');
  assert.deepEqual(r.orchChat.sent, []);
  r.runners.onChatEvent('p-allowed', one.runner, chat.end('끝났습니다. 자세한 설명...'));
  await r.settled(); await r.fire();
  assert.equal(r.orchChat.sent.length, 1);
  assert.match(r.orchChat.sent[0].text, /runner runner-\d "로그인 러너" \(claude, allowed\) reported done: "간격을 '8px'로 맞추고 푸시했습니다\."\./);
  assert.doesNotMatch(r.orchChat.sent[0].text, /Its last words/, 'the report is the news, not the chat\'s last message');
  assert.match(r.orchChat.sent[0].text, /ADE closed its task "로그인" on the board and ended the runner \(its conversation is kept: runner_send continues it\): unless more work follows from it, there is nothing to do\./, 'its only runner is done: ADE closes the task');
  let ledgerNow = await r.store.ledger(r.entry.id);
  assert.deepEqual([ledgerNow.tasks[0].status, ledgerNow.tasks[0].summary, ledgerNow.runners[0].state], ['done', '간격을 "8px"로 맞추고 푸시했습니다.', 'archived'], 'closed with the runner\'s summary, and the runner ended (nothing comes back to it)');
  assert.ok(r.notices().some(event => event.kind === 'done' && event.detail === '로그인'), 'the user is told the task is done without waiting for the orchestrator');
  assert.equal(r.projects.get('p-allowed').chats.get(one.runner), undefined, 'its session ended: nothing left running to end another turn');
  const seen = await r.call('overview');
  assert.deepEqual([seen.runners.length, seen.archived, seen.limits.live], [0, 1, 0], 'off the list: it ended');
  assert.deepEqual([ledgerNow.runners[0].taskId, ledgerNow.runners[0].report.summary], [first.task, '간격을 "8px"로 맞추고 푸시했습니다.'], 'its task and report stay in the ledger');

  // New work for another task: the runner moves (its session opens again), and its old report is no longer its word.
  const moved = await r.call('runner_send', { runner: one.runner, message: '이제 결제 화면도 봐라', task_id: second.task });
  assert.equal(moved.task, second.task);
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([ledger.tasks[0].runnerIds, ledger.tasks[1].runnerIds, ledger.runners[0].taskId, ledger.runners[0].report], [[], [one.runner], second.task, undefined]);
  // Or by the task: naming the runners of a task takes them off the others.
  await r.call('task_upsert', { task: first.task, runners: [one.runner.slice(0, 8)] });
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([ledger.tasks[0].runnerIds, ledger.tasks[1].runnerIds, ledger.runners[0].taskId], [[one.runner], [], first.task]);
  await r.call('task_upsert', { task: first.task, runners: [] });
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].taskId, undefined);
  await assert.rejects(r.call('task_upsert', { task: first.task, runners: ['no-such-runner'] }), { code: 'NOT_FOUND' });

  // Blocked or failed: the user is told too.
  r.changes.length = 0;
  await r.call('task_done', { check: [], status: 'blocked', summary: '테스트 계정이 없습니다.' }, r.as(one.runner));
  assert.deepEqual(r.notices(), [{ kind: 'failed', orchId: r.entry.id, title: '오케', runner: '로그인 러너', reason: 'blocked', detail: '테스트 계정이 없습니다.' }]);
  assert.deepEqual(orchNotice(r.notices()[0]), { title: '오케 - 러너 막힘', body: '로그인 러너: 테스트 계정이 없습니다.', sound: 'attention' });
});

test('a task with several runners closes when all of them are done; turns that are no news wake nobody', async t => {
  const r = await rig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '앞단', new_task: { title: '로그인 개편', steps: ['앞단', '뒷단'] } });
  const other = await r.call('runner_start', { project: r.allowed, task: '뒷단', task_id: made.task });
  const project = r.projects.get('p-allowed'), first = project.chats.get(made.runner), second = project.chats.get(other.runner);
  // A runner that still runs something it started (a server its report points to) keeps its session when it is done.
  first.busy = () => true;
  await r.call('task_done', { check: [], summary: '앞단 끝' }, r.as(made.runner));
  r.runners.onChatEvent('p-allowed', made.runner, first.end('앞단을 끝냈습니다.'));
  await r.settled(); await r.fire();
  let ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.tasks[0].status, 'active', 'one of two runners is done: the task stays open');
  assert.match(r.orchChat.sent[0].text, /Its task "로그인 개편" is still open on the user's board/);
  assert.equal(ledger.runners[0].state, 'live', 'it still runs something, so it is not parked');
  assert.equal((await r.call('overview')).limits.live, 1, 'but a runner that is done holds no place');

  // Its leftover wait ends another turn: nothing new, nobody is woken.
  r.runners.onChatEvent('p-allowed', made.runner, first.end('대기 모니터가 끝났습니다. 할 일은 없습니다.'));
  await r.settled(); await r.fire();
  assert.equal(r.orchChat.sent.length, 1, 'a finished runner\'s idle turn is no news');

  // A compact ADE ran by itself while the second runner was idle is no news either; one the orchestrator asked for is.
  second.events = second.storedEvents();
  second.events.push({ kind: 'user', text: '/compact', by: 'ade', seq: 99, at: 1 });
  r.runners.onChatEvent('p-allowed', other.runner, second.end(''));
  await r.settled(); await r.fire();
  assert.equal(r.orchChat.sent.length, 1, 'an idle compact wakes nobody');
  await r.call('runner_compact', { runner: other.runner });
  r.runners.onChatEvent('p-allowed', other.runner, second.end('압축했습니다.'));
  await r.settled(); await r.fire();
  assert.equal(r.orchChat.sent.length, 2, 'a compact the orchestrator asked for is told');

  // The second runner is done too: the task closes, and the summary is the orchestrator's to write when there were several.
  await r.call('task_done', { check: [], summary: '뒷단 끝' }, r.as(other.runner));
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([ledger.tasks[0].status, ledger.tasks[0].steps.map(step => step.state)], ['done', ['skipped', 'skipped']], 'steps nobody started are not done with the task');
});

test('the ledger is what an orchestrator reads back, and what the board draws', async t => {
  const r = await rig(t);
  const task = await r.call('task_upsert', { title: '로그인', steps: [{ text: '원인', state: 'done' }, { text: '수정', state: 'doing' }, '검증', { text: '문서', state: 'skipped' }] });
  const closed = await r.call('task_upsert', { title: '옛 작업', status: 'cancelled' });
  await assert.rejects(r.call('decision_log', {}), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('decision_log', { decision: 'x', task_id: 'nope-nope' }), { code: 'NOT_FOUND' });
  for (let at = 0; at < TASKS.decisions + 2; at++) { r.tick(1); await r.call('decision_log', { decision: `결정 ${at}`, ...(at === TASKS.decisions + 1 && { task_id: task.task }) }); }
  const one = await r.call('runner_start', { project: r.allowed, task: '고쳐라', title: '러너', task_id: task.task, model: 'haiku', effort: 'low' });
  r.runners.onChatEvent('p-allowed', one.runner, r.projects.get('p-allowed').chats.get(one.runner).end('첫 줄입니다.\n둘째 줄'));
  await r.settled();

  const seen = await r.call('overview');
  assert.deepEqual(seen.tasks, [{ id: task.task, title: '로그인', status: 'active', steps: ['[x] 원인', '[~] 수정', '[ ] 검증', '[-] 문서'], runners: [one.runner] }]);
  assert.deepEqual(seen.closed, [{ id: closed.task, title: '옛 작업', status: 'cancelled' }]);
  assert.deepEqual(seen.decisions.map(item => item.text), Array.from({ length: TASKS.decisions }, (_, at) => `결정 ${at + 2}`), 'the latest ones');
  assert.equal(seen.decisions.at(-1).task, task.task);

  const board = await r.ledger.board(r.entry.id);
  assert.deepEqual(board.tasks.map(item => [item.title, item.status, item.steps.length, item.runnerIds]), [['로그인', 'active', 4, [one.runner]], ['옛 작업', 'cancelled', 0, []]]);
  assert.deepEqual(board.runners.map(item => [item.id, item.title, item.state, item.status, item.agent, item.model, item.effort, item.projectId, item.chatId, item.root, item.taskId, item.turns, item.costUsd, item.contextTokens, item.lastLine, item.approvals]),
    [[one.runner, '러너', 'live', 'idle', 'claude', 'haiku', 'low', 'p-allowed', one.runner, r.allowed, task.task, 1, 0.25, 1200, '첫 줄입니다.', 0]]);
  assert.deepEqual(board.totals, { costUsd: 0.25, turns: 1 });
  assert.equal(board.decisions.length, TASKS.decisions + 2);
  // A parked runner stays on the board, without a session.
  await r.call('runner_close', { runner: one.runner });
  assert.deepEqual((await r.ledger.board(r.entry.id)).runners.map(item => [item.state, item.status, item.approvals]), [['parked', 'closed', undefined]]);
});

test('the board is drawn from the ledger, and runner messages use the real chat pane', async () => {
  const read = file => fs.readFile(new URL(file, import.meta.url), 'utf8');
  const view = await read('../apps/web/src/orchestration/OrchestrationView.tsx'), drawer = await read('../apps/web/src/orchestration/RunnerDrawer.tsx'), main = await read('../apps/web/src/main.tsx');
  const pane = await read('../apps/web/src/ChatPane.tsx'), css = await read('../apps/web/src/orchestration/orchestration.css'), store = await read('../apps/web/src/orchestration/store.ts');
  assert.match(store, /api<Board>\('orch\/board'/, 'one request gives the board; the window does not put it together from chats');
  assert.match(view, /data-board=\{hasBoard \|\| undefined\}/, 'an orchestrator with no task and no runner is its conversation only');
  assert.match(drawer, /writable = runner.state !== 'archived' && !runner.detached && can\('chat\/send'\)/);
  assert.match(drawer, /<ChatPane embed=\{writable \? 'runner' : 'reader'\}[^\n]*id: runner.chatId/);
  assert.match(drawer, /useChatCtx\(\{ hub, projectId: runner.projectId, root: runner.root/);
  assert.match(drawer, /'orch\/runner\/view'[\s\S]*'orch\/runner\/rest'/, 'the server opens the runner\'s project for the reader and is told when it is done');
  assert.match(pane, /embed\?: 'orchestrator' \| 'runner' \| 'reader'/);
  assert.match(css, /\.chat-pane\[data-embed=reader\] \.chat-dock \{ display: none; \}/, 'only the read-only drawer hides the composer');
  // A project's messages go to every screen that shows it (its workspace and a runner's drawer): the first asks the server, the last lets go.
  assert.match(main, /subscribe\(projectId, handler, cursors\) \{/);
  assert.match(main, /for \(const handlers of told\)[^\n]*for \(const handler of \[\.\.\.handlers\.keys\(\)\]\) handler\(message\);/);
  assert.match(main, /setRequestedChat\(/, 'taking a runner out asks its project\'s workspace for the tab');
});


test('a runner gets its task and steps in one call, marks the steps itself, and starts on the cheap default', async t => {
  const r = await rig(t);
  const started = await r.call('runner_start', { project: r.allowed, task: '버튼 간격을 고쳐라', new_task: { title: '버튼 간격', steps: ['원인 찾기', '고치기', '스크린샷'] } });
  let ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.tasks.length, 1, 'the task is made in the same call');
  assert.deepEqual([ledger.tasks[0].title, ledger.tasks[0].runnerIds, ledger.runners[0].taskId, ledger.runners[0].title], ['버튼 간격', [started.runner], started.task, '버튼 간격']);
  // The steps come under the task, numbered for task_step.
  const chat = r.projects.get('p-allowed').chats.get(started.runner);
  assert.match(chat.sent[0].text, /버튼 간격을 고쳐라\n\nSteps of your task \(mark each with task_step as you start and finish it\):\n1\. \[ \] 원인 찾기\n2\. \[ \] 고치기\n3\. \[ \] 스크린샷/);
  // Neither model nor effort named: the user's runner default, not the last pick in the ADE mode.
  assert.deepEqual([r.opened.at(-1).defaults.model, r.opened.at(-1).defaults.effort], ['sonnet', 'medium']);
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', task_id: started.task, new_task: { title: 'y' } }), { code: 'INVALID_INPUT' }, 'one or the other');

  const me = r.as(started.runner);
  await assert.rejects(r.call('task_step', {}, me), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('task_step', { step: 1 }, me), { code: 'INVALID_INPUT' }, 'a state is needed');
  await assert.rejects(r.call('task_step', { step: 9, state: 'done' }, me), { code: 'NOT_FOUND' });
  await assert.rejects(r.call('task_step', { step: 1, state: 'done' }, r.as('not-a-runner')), { code: 'FORBIDDEN' });
  r.changes.length = 0;
  assert.deepEqual(await r.call('task_step', { step: 1, state: 'done' }, me), { steps: '1/3' });
  await r.call('task_step', { step: 2, state: 'doing' }, me);
  await r.call('task_step', { add: '테스트 추가' }, me);
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(ledger.tasks[0].steps.map(step => step.state), ['done', 'doing', 'todo', 'todo']);
  assert.equal(r.changes.length, 3, 'the board is told each time');
  // Done: the step it was on is done with it, and the task closes (it is the task's only runner). Steps it never started are skipped, not done: the
  // board used to show work nobody did as done.
  await r.call('task_done', { check: [], summary: '고쳤습니다.' }, me);
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(ledger.tasks[0].steps.map(step => step.state), ['done', 'done', 'skipped', 'skipped']);
  assert.deepEqual(ledger.tasks[0].steps.map(step => Boolean(step.unmarked)), [false, false, true, true]);
  assert.deepEqual([ledger.tasks[0].status, ledger.tasks[0].summary], ['done', '고쳤습니다.'], 'ADE closes it: the user does not wait for another turn of the orchestrator');
});

test('runners sharing a task (one per repository) mark only their own steps', async t => {
  const r = await rig(t);
  const a = await r.call('runner_start', { project: r.allowed, task: 'web 쪽', new_task: { title: '인사 문구', steps: ['web 수정', 'api 수정', '테스트'] } });
  const b = await r.call('runner_start', { project: r.allowed, task: 'api 쪽', task_id: a.task });
  const A = r.as(a.runner), B = r.as(b.runner), states = async () => (await r.store.ledger(r.entry.id)).tasks[0].steps.map(step => step.state);
  await r.call('task_step', { step: 1, state: 'doing' }, A);
  await assert.rejects(r.call('task_step', { step: 2, state: 'skipped' }, A), { code: 'INVALID_INPUT', message: /skip only a step you started/ }, 'a step nobody started is not skipped by a runner whose work it is not');
  await r.call('task_step', { step: 2, state: 'doing' }, B);
  await assert.rejects(r.call('task_step', { step: 2, state: 'done' }, A), { code: 'INVALID_INPUT', message: /another runner's work/ });
  await assert.rejects(r.call('task_step', { step: 1, state: 'skipped' }, B), { code: 'INVALID_INPUT', message: /another runner's work/ });
  assert.deepEqual(await states(), ['doing', 'doing', 'todo']);
  // A finishing first settles only its own steps: B is still at work on its own.
  await r.call('task_done', { check: [], summary: 'web 끝' }, A);
  assert.deepEqual(await states(), ['done', 'doing', 'todo']);
  await r.call('task_step', { step: 3, state: 'done' }, B);
  await r.call('task_done', { check: [], summary: 'api 끝' }, B);
  assert.deepEqual(await states(), ['done', 'done', 'done']);
});

test('opus and deep effort need a reason, which is kept', async t => {
  const r = await rig(t);
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', model: 'opus' }), { code: 'INVALID_INPUT', message: /reason/ });
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', effort: 'max' }), { code: 'INVALID_INPUT', message: /reason/ });
  assert.equal((await r.store.ledger(r.entry.id)).runners.length, 0);
  const cheap = await r.call('runner_start', { project: r.allowed, task: '문구 수정', model: 'haiku', effort: 'low' });
  assert.deepEqual([r.opened.at(-1).defaults.model, r.opened.at(-1).defaults.effort], ['haiku', 'low']);
  const strong = await r.call('runner_start', { project: r.allowed, task: '경쟁 상태 디버깅', title: '경쟁 상태', model: 'opus', reason: 'sonnet 러너가 두 번 실패했다' });
  const journal = await r.store.readJournal(r.entry.id);
  assert.equal(journal.find(item => item.kind === 'runner_start' && item.runner === strong.runner).reason, 'sonnet 러너가 두 번 실패했다');
  assert.match(journal.findLast(item => item.kind === 'decision').text, /경쟁 상태: opus medium \(sonnet 러너가 두 번 실패했다\)/);
  await assert.rejects(r.call('runner_set', { runner: cheap.runner, effort: 'xhigh' }), { code: 'INVALID_INPUT', message: /reason/ });
  await r.call('runner_set', { runner: cheap.runner, effort: 'xhigh', reason: '설계가 어렵다' });
});

test('a runner that answers on a task without task_done: the orchestrator is told the task is still open', async t => {
  const r = await rig(t);
  const started = await r.call('runner_start', { project: r.allowed, task: 'MCP가 무엇인지 두 줄로', new_task: { title: 'MCP 설명' } });
  const chat = r.projects.get('p-allowed').chats.get(started.runner);
  r.runners.onChatEvent('p-allowed', started.runner, chat.end('MCP는 도구를 잇는 프로토콜입니다.'));
  await r.settled(); await r.fire();
  assert.match(r.orchChat.sent.at(-1).text, /ended its turn\. It sent no task_done and its task "MCP 설명" is still open: if its last words finish it, close it with task_upsert[^\n]*Its last words: "MCP는/);
  assert.equal((await r.store.ledger(r.entry.id)).tasks[0].status, 'active', 'ADE does not close it on a guess');
});

test('new work for a runner whose task is closed goes on a task (the same one with steps, or a new one for different work), so the board shows every follow-up', async t => {
  const r = await rig(t);
  const first = await r.call('runner_start', { project: r.allowed, task: '번호 버그를 고쳐라', new_task: { title: '번호 버그', steps: ['고치기'] } });
  await r.call('task_done', { check: [], summary: '고쳤습니다.' }, r.as(first.runner));
  // Measured: the follow-up went to the same runner with no task, and the board kept showing only the first task.
  await assert.rejects(r.call('runner_send', { runner: first.runner, message: 'undone 명령도 추가해라' }), { code: 'INVALID_INPUT', message: /"번호 버그" is done[^]*new_task/ });
  await assert.rejects(r.call('runner_send', { runner: first.runner, message: 'x', task_id: first.task, new_task: { title: 'y' } }), { code: 'INVALID_INPUT' }, 'one or the other');
  const next = await r.call('runner_send', { runner: first.runner, message: 'undone 명령도 추가해라', new_task: { title: 'undone 명령', steps: ['명령 추가', '테스트'] } });
  const ledger = await r.store.ledger(r.entry.id), made = ledger.tasks.find(task => task.id === next.task);
  assert.deepEqual([made.title, made.status, made.runnerIds, ledger.runners[0].taskId], ['undone 명령', 'active', [first.runner], next.task], 'made in the same call, the runner moved onto it');
  const chat = r.projects.get('p-allowed').chats.get(first.runner);
  assert.match(chat.sent.at(-1).text, /undone 명령도 추가해라\n\nSteps of your task[^]*1\. \[ \] 명령 추가\n2\. \[ \] 테스트/);
  // While its task is open, answers and corrections need no task.
  assert.equal((await r.call('runner_send', { runner: first.runner, message: '테스트 이름은 한국어로' })).status, 'sent');
  assert.match(toolsFor('orchestrator').find(tool => tool.name === 'runner_send').description, /task_id names the one it carries on[^]*new_task makes one for different work in the same call/);
  // One card per piece of work: more of the same work is steps on its task, only different work a new one (the board had a card per request).
  assert.match(ORCHESTRATOR_PROMPT, /a task is one piece of work on one subject[^\n]*not one request[^\n]*More of the SAME work[^\n]*"steps"[^\n]*Only different work is a new task: new_task, also on runner_send to a runner that already worked/);
  assert.match(RUNNER_PROMPT, /in the language of the user's own messages[^\n]*even when your orchestrator writes to you in another: task_done's summary/, 'measured: runners reported in English to a Korean user');
  assert.match(ORCHESTRATOR_PROMPT, /When you still give them to one runner[^\n]*say why in a few words/);
  // Measured with a small orchestrator: the prompt alone did not make it say why; the note at the moment of its reply did.
  assert.match(made.note ?? next.note, /If you gave them all to this one runner, say why in a few words in your reply: which part needs which/);
  // Measured: a runner in a shared folder branched its next task from its earlier unmerged branch, and the two tasks' commits mixed.
  assert.match(RUNNER_PROMPT, /New work on a new task starts from the project's main branch, not from the branch of your earlier work/);
});

test('a model or effort above the user\'s runner default needs a reason, as opus does', async t => {
  const r = await rig(t); // the default here: sonnet, medium
  await assert.rejects(r.call('runner_start', { project: r.allowed, task: 'x', effort: 'high' }), { code: 'INVALID_INPUT', message: /effort high \(default medium\) costs more than the user's runner default/ });
  await r.call('runner_start', { project: r.allowed, task: 'x', effort: 'high', reason: '여러 모듈의 경합 조건' });
  await r.call('runner_start', { project: r.allowed, task: 'x', model: 'haiku', effort: 'low' }); // cheaper: no reason
  assert.deepEqual(aboveDefault('claude', { model: 'sonnet' }, { model: 'haiku', effort: 'low' }), ['model sonnet (default haiku)'], 'measured: Sonnet picked over a Haiku default');
  assert.deepEqual(aboveDefault('claude', { model: 'claude-haiku-5-5', effort: 'low' }, { model: 'haiku', effort: 'low' }), []);
  assert.deepEqual(aboveDefault('claude', { model: 'sonnet' }, { model: '', effort: 'medium' }), [], 'the CLI\'s own default model is not ranked');
  assert.deepEqual(aboveDefault('codex', { effort: 'high' }, { model: '', effort: 'low' }), ['effort high (default low)']);
  assert.deepEqual(aboveDefault('grok', { effort: 'high' }, undefined), []);
  const decisions = (await r.store.readJournal(r.entry.id, 50)).filter(item => item.kind === 'decision');
  assert.match(decisions.at(-1).text, /high \(여러 모듈의 경합 조건\)/, 'the reason is kept');
});

test('task_done marks the commits the runner made for its task; a later task starts where the last one ended', async t => {
  const r = await rig(t);
  r.hooks.startHead = 'a'.repeat(40); r.hooks.git = { branch: 'main', dirty: 0 };
  const one = await r.call('runner_start', { project: r.allowed, task: '번호', new_task: { title: '번호 버그' } });
  const asked = [];
  r.hooks.mark = (who, since) => { asked.push(since); return { root: r.allowed, branch: 'fix', from: since[0], to: 'b'.repeat(40) }; };
  await r.call('task_done', { check: [], summary: '끝' }, r.as(one.runner));
  let ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(asked[0], ['a'.repeat(40)], 'its first task starts at the commit it started on');
  assert.deepEqual(ledger.tasks[0].changes, [{ runner: one.runner, root: r.allowed, branch: 'fix', from: 'a'.repeat(40), to: 'b'.repeat(40) }]);
  const two = await r.call('runner_send', { runner: one.runner, message: '다음', new_task: { title: 'done 명령' } });
  r.hooks.mark = (who, since) => { asked.push(since); return { root: r.allowed, branch: 'fix', from: since[0], to: 'c'.repeat(40) }; };
  await r.call('task_done', { check: [], summary: '끝' }, r.as(one.runner));
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(asked[1], ['b'.repeat(40), 'a'.repeat(40)], 'the next task starts where the last report ended');
  assert.deepEqual(ledger.tasks.find(task => task.id === two.task).changes.map(item => [item.from[0], item.to[0]]), [['b', 'c']]);
  // No commit for a task (from = to): nothing is marked.
  const three = await r.call('runner_send', { runner: one.runner, message: '조사만', new_task: { title: '조사' } });
  r.hooks.mark = () => ({ root: r.allowed, branch: 'fix', from: 'c'.repeat(40), to: 'c'.repeat(40) });
  await r.call('task_done', { check: [], summary: '조사 끝' }, r.as(one.runner));
  assert.equal((await r.store.ledger(r.entry.id)).tasks.find(task => task.id === three.task).changes, undefined);
});

test('an orchestrator names itself with orchestrator_rename; runners have no such tool', async t => {
  const r = await rig(t);
  assert.ok(toolsFor('orchestrator').some(tool => tool.name === 'orchestrator_rename'));
  assert.ok(!toolsFor('runner').some(tool => tool.name === 'orchestrator_rename'));
  // The tool says when to use it (ADE also names a default-named orchestrator itself, autoname.js), so the always-read prompt does not repeat it.
  assert.match(toolsFor('orchestrator').find(tool => tool.name === 'orchestrator_rename').description, /as soon as the work is clear[\s\S]*never when the user named it themselves/);
  assert.deepEqual(await r.call('orchestrator_rename', { name: '로그인 개선' }), { name: '로그인 개선' });
  assert.equal((await r.store.get(r.entry.id)).title, '로그인 개선');
  await assert.rejects(r.call('orchestrator_rename', { name: '  ' }), { code: 'INVALID_INPUT' });
});


test('a runner that ended its turn with steps left: the notice names them and says to send it on, and one left idle is reminded once', async t => {
  const r = await rig(t);
  const started = await r.call('runner_start', { project: r.allowed, task: '세 가지를 고쳐라', new_task: { title: '고치기', steps: ['하나', '둘', '셋'] } });
  const chat = r.projects.get('p-allowed').chats.get(started.runner);
  r.runners.onChatEvent('p-allowed', started.runner, chat.end('첫 번째를 고쳤습니다. 이어서 두 번째를 할까요?'));
  await r.settled(); await r.fire();
  const told = r.orchChat.sent.at(-1).text;
  assert.match(told, /Steps still open: "하나", "둘", "셋"\. A runner that ended its turn does nothing until you send it on[^\n]*runner_send/);
  assert.match(told, /Its last words end with a question: when the user's request and the ledger settle it, answer it with runner_send; ask_user only when only the user can decide/);
  assert.match(ORCHESTRATOR_PROMPT, /A runner that ended its turn with steps left does nothing until you send it on/);
  assert.match(RUNNER_PROMPT, /Keep going\.[^\n]*With steps of your task left, do the next one\. End your turn only when the task is done \(task_done\), when only the user can decide \(ask_user\)/);

  // Nothing before the stall time; then once, and not again for the same turn end.
  const sent = () => r.orchChat.sent.length, before = sent();
  r.tick(5 * 60_000); await r.runners.tick(); await r.settled(); await r.fire();
  assert.equal(sent(), before);
  r.tick(6 * 60_000); await r.runners.tick(); await r.settled(); await r.fire();
  assert.match(r.orchChat.sent.at(-1).text, /has been idle for 11 minutes with its task "고치기" not done, and nothing asks the user\. Steps still open: "하나"/);
  const after = sent();
  r.tick(30 * 60_000); await r.runners.tick(); await r.settled(); await r.fire();
  assert.equal(sent(), after, 'once for one turn end');

  // A runner that asked the user is not reminded (the card is the user\'s), nor one that reported.
  await r.call('runner_send', { runner: started.runner, message: '계속' });
  const asking = await r.call('runner_start', { project: r.allowed, task: '묻기', new_task: { title: '묻는 일', steps: ['물어보기'] } });
  void r.call('ask_user', { question: '어느 쪽으로 할까요?', summary: '근거 한 줄', options: [{ label: 'A' }, { label: 'B' }] }, r.as(asking.runner)).catch(() => {});
  await r.settled();
  r.runners.onChatEvent('p-allowed', asking.runner, r.projects.get('p-allowed').chats.get(asking.runner).end('물어봤습니다.'));
  await r.settled(); await r.fire();
  const asked = sent();
  r.tick(20 * 60_000); await r.runners.tick(); await r.settled(); await r.fire();
  assert.equal(r.orchChat.sent.slice(asked).filter(item => /asking|묻는 일/.test(item.text)).length, 0, 'the user decides: no reminder to send it on');
});

test('a runner that ended with words only gets its last words as the report of its task, once', async t => {
  const r = await rig(t);
  const reports = createReports({ store: r.store, host: { chat: () => undefined, media: () => {}, file: () => {}, git: () => null, reserved: () => [], changed: () => {} } });
  r.hooks.lastWords = (orchId, runner, text) => reports.auto(orchId, { taskId: runner.taskId, title: runner.title, by: { kind: 'runner', id: runner.id, title: runner.title }, text, runner: runner.id });
  const started = await r.call('runner_start', { project: r.allowed, task: 'MCP가 무엇인지 두 줄로', new_task: { title: 'MCP 설명' } });
  const chat = r.projects.get('p-allowed').chats.get(started.runner);
  r.runners.onChatEvent('p-allowed', started.runner, chat.end('MCP는 도구를 잇는 프로토콜입니다.'));
  await r.settled();
  const ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.reports.length, 1);
  const report = await reports.read(r.entry.id, ledger.reports[0].id);
  assert.equal(report.taskId, ledger.tasks[0].id);
  assert.equal(report.blocks[0].text, 'MCP는 도구를 잇는 프로토콜입니다.');
  r.runners.onChatEvent('p-allowed', started.runner, chat.end('덧붙입니다.'));
  await r.settled();
  assert.equal((await r.store.ledger(r.entry.id)).reports.length, 1, 'the task has a report now');
});

test('a follow-up answered without task_done names what the earlier result left unverified (feedback #70)', async t => {
  const r = await rig(t);
  const first = await r.call('runner_start', { project: r.allowed, task: '우편 점검', new_task: { title: '우편 점검' } });
  await r.call('task_done', { check: [], unverified: ['받는 분이 승인한 뒤의 도착'], summary: '시험 우편을 보냈습니다.' }, r.as(first.runner));
  await r.call('runner_send', { runner: first.runner, task_id: first.task, message: '도착했는지 읽기 전용으로 확인' });
  const chat = r.projects.get('p-allowed').chats.get(first.runner);
  r.runners.onChatEvent('p-allowed', first.runner, chat.end('도착해서 열람됐습니다.'));
  await r.settled(); await r.fire();
  assert.match(r.orchChat.sent.at(-1).text, /earlier result listed as not verified: "받는 분이 승인한 뒤의 도착"[^\n]*only what still holds/);
});
