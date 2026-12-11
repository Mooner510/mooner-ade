// What waits on the user (docs/ORCHESTRATOR.md, "확인 필요"): the runners' approvals gathered in one place, and the questions asked with ask_user.
// A question returns at once; the user's answer reaches the chat that asked as the user's own message, a closed one as ADE's notice.
// The local server is replaced by a small stand-in: chats that record what they get.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createRunners } from '../apps/local-server/src/orchestration/runners.js';
import { createInbox, answerText, dismissText, ASKS, FOLLOW_MS } from '../apps/local-server/src/orchestration/inbox.js';
import { createOrchRoutes } from '../apps/local-server/src/orchestration/routes.js';
import { orchestrationSettings, orchConfig } from '../apps/local-server/src/orchestration/settings.js';
import { callTool, toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { chatPrompt } from '../apps/local-server/src/chat-prompt.js';
import { formatMessage } from '../apps/desktop/builtin-plugins/agent-bus/bus.mjs';
import { isOrchEvent, orchNotice } from '../apps/web/src/orchestration/notify.ts';

async function rig(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-inbox-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const allowed = path.join(root, 'dev', 'allowed');
  await fs.mkdir(allowed, { recursive: true });
  let clock = 1_000_000, ids = 0;
  const settings = orchestrationSettings({ devFolders: [path.join(root, 'dev')], devFoldersSet: true });
  const store = createOrchStore({ root: path.join(root, 'data'), now: () => clock });
  const entry = await store.create({ title: '오케', agent: 'claude', config: orchConfig({ access: 'manual', projects: [allowed] }) });
  const projects = new Map(), timers = [], changes = [];
  const fakeChat = (project, id, { agent, defaults = {} }) => {
    const events = [], approvals = []; let role = '', orch = '', status = 'idle';
    const chat = { agent, sent: [], steer: agent !== 'cursor', busTag: () => `tag-${id}`, role: () => role, orch: () => orch, setRole: async (next, owner) => { role = next; orch = owner; }, setCompactWindow: async value => { chat.compactWindow = value; }, setIdleCompact: async value => { chat.idleCompact = value; },
      state: () => ({ status, model: null, effort: null, permissionMode: defaults.permissionMode ?? 'default', cwd: project.root, sessionId: 's1', capabilities: { steer: chat.steer, permissionModes: ['default', 'auto'] } }),
      storedEvents: () => events, replay: () => ({ state: chat.state(), approvals: [...approvals] }), recentUserInstructions: () => [],
      rename: async () => {}, set: async () => {}, interrupt: async () => { status = 'idle'; },
      send: async (text, images, options = {}) => { if (chat.refuse) throw new Error('no'); chat.sent.push({ text, ...options }); },
      close: async () => {},
      // test helpers
      work: () => { status = 'working'; }, rest: () => { status = 'idle'; }, approvals,
      say(text) { events.push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], seq: events.length + 1, at: clock }); } };
    project.chats.set(id, chat);
    return chat;
  };
  const home = { id: 'home', root: path.join(root, 'home'), chats: new Map() }, orchChat = fakeChat(home, entry.chatId, { agent: 'claude' });
  await orchChat.setRole('orchestrator', entry.id);
  projects.set('home', home);
  const chatAt = (projectId, chatId) => projects.get(projectId)?.chats.get(chatId);
  const changed = events => changes.push(events ?? []);
  let inbox;
  const runners = createRunners({ store, now: () => clock, newId: () => `runner-${++ids}`.padEnd(12, '0'), setTimer: (run, ms) => { const timer = { run, ms, unref() {} }; timers.push(timer); return timer; }, clearTimer: timer => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
    host: { settings: () => settings,
      project: async folder => { const id = `p-${path.basename(folder)}`; if (!projects.has(id)) projects.set(id, { id, root: folder, chats: new Map() }); return projects.get(id); },
      projectById: id => projects.get(id), chat: chatAt, openChat: async (project, id, options) => project.chats.get(id) ?? fakeChat(project, id, options),
      closeChat: async (project, id) => { project.chats.delete(id); }, orchestratorChat: async () => orchChat, account: async () => ({ account: 'cli', auth: 'login' }),
      events: async () => [], git: async () => null, message: formatMessage, changed, waiting: orchId => inbox.waiting(orchId), retired: (orchId, runnerId) => inbox.dropRunner(orchId, runnerId) } });
  inbox = createInbox({ store, now: () => clock, newId: () => `ask-${++ids}`.padEnd(10, '0'),
    host: { chat: chatAt, orchestratorChat: async () => orchChat, runnerChat: (orchId, runnerId) => runners.chatOf(orchId, runnerId), changed,
      member: (projectId, chatId) => { const chat = chatAt(projectId, chatId), role = chat?.role() ?? ''; return role ? { role, orchId: chat.orch() } : null; } } });
  const route = createOrchRoutes({ store, inbox, host: { settings: () => settings, home: async () => home, openChat: async () => orchChat, closeChat: async () => {}, changed, devFolders: async () => [] } });
  const caller = { projectId: 'home', chatId: entry.chatId, role: 'orchestrator', orch: entry.id };
  const call = (name, args = {}, who = caller) => callTool(who, name, args).then(answer => answer.value);
  async function runner(agent = 'claude') {
    const made = await call('runner_start', { project: allowed, task: '로그인 고치기', title: '로그인', agent });
    const chat = projects.get('p-allowed').chats.get(made.runner);
    return { id: made.runner, chat, caller: { projectId: 'p-allowed', chatId: made.runner, role: 'runner', orch: entry.id } };
  }
  const settled = () => new Promise(resolve => setTimeout(resolve, 60));
  const notices = () => changes.flat();
  return { allowed, store, entry, runners, inbox, route, orchChat, caller, call, runner, settled, changes, notices, projects, tick: ms => { clock += ms; } };
}

test('ask_user is offered to an orchestrator and to a runner, and to nobody else', async t => {
  await rig(t); // the tools are defined with the modules that answer them
  assert.ok(toolsFor('orchestrator').some(tool => tool.name === 'ask_user'));
  assert.ok(toolsFor('runner').some(tool => tool.name === 'ask_user'));
  assert.deepEqual(toolsFor(''), []);
});

test('a question returns at once and the answer reaches the orchestrator as the user\'s own message', async t => {
  const r = await rig(t);
  await assert.rejects(r.call('ask_user', {}), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('ask_user', { question: '어디에?', summary: '근거 한 줄', options: ['하나'] }), { code: 'INVALID_INPUT' }, 'one choice is no choice');
  await assert.rejects(r.call('ask_user', { question: '어디에?', summary: '근거 한 줄', options: ['a', 'a'] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('ask_user', { question: '어디에?', summary: '근거 한 줄', options: Array.from({ length: ASKS.options + 1 }, (_, at) => `o${at}`) }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('ask_user', { question: '어디에?', summary: '근거 한 줄', detail: '가'.repeat(601), options: ['a', 'b'] }), { code: 'INVALID_INPUT', message: /report/ }, 'the explanation is always shown, so a long one goes in a report'); // RICH.detail
  const made = await r.call('ask_user', { question: '어느 브랜치에 올릴까요?', options: [{ label: 'develop', description: '권장' }, 'main'], detail: '릴리스 직전입니다.' });
  assert.match(made.note, /arrives later as a message from the user/);
  assert.deepEqual(r.orchChat.sent, [], 'nothing is sent until the user answers');
  assert.equal((await r.call('ask_user', { question: '어느 브랜치에 올릴까요?' })).ask, made.ask, 'asked twice: one card');
  assert.equal(await r.inbox.count(r.entry.id), 1);
  assert.deepEqual(r.notices().filter(item => item.kind === 'needs'), [{ kind: 'needs', orchId: r.entry.id, title: '오케', reason: 'question', detail: '어느 브랜치에 올릴까요?' }], 'one notification for one card');

  const list = await r.route('orch/inbox', { id: r.entry.id });
  assert.deepEqual(list.asks, [{ id: made.ask, kind: 'question', from: { kind: 'orchestrator' }, question: '어느 브랜치에 올릴까요?', detail: '릴리스 직전입니다.', options: [{ label: 'develop', description: '권장' }, { label: 'main' }], multiple: false, at: 1_000_000 }]);
  assert.equal((await r.route('orch/state', {})).orchestrators[0].needs, 1, 'the number on the list and on the mode switch');
  assert.deepEqual((await r.call('overview')).asked, [{ ask: made.ask, question: '어느 브랜치에 올릴까요?' }], 'the orchestrator sees what it still waits for');
  await assert.rejects(r.route('orch/inbox', { id: r.entry.id }, 'orchestrator'), { code: 'FORBIDDEN' }, 'a plugin session never reads or answers the cards');
  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: made.ask, answer: ['develop'] }, 'agent-bus'), { code: 'FORBIDDEN' });

  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: made.ask, answer: [] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: made.ask, answer: ['develop', 'main'] }), { code: 'INVALID_INPUT' }, 'one answer unless several may be chosen');
  await r.route('orch/ask/answer', { id: r.entry.id, ask: made.ask, answer: ['develop'] });
  assert.deepEqual(r.orchChat.sent, [{ text: '> 어느 브랜치에 올릴까요?\n\ndevelop' }], 'no `by`: these are the user\'s words');
  assert.equal(await r.inbox.count(r.entry.id), 0);
  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: made.ask, answer: ['main'] }), { code: 'NOT_FOUND' }, 'answered once');
  const ask = (await r.store.ledger(r.entry.id)).asks[0];
  assert.deepEqual([ask.state, ask.answer, ask.delivered], ['answered', ['develop'], true]);
  assert.deepEqual((await r.store.readJournal(r.entry.id)).filter(item => item.kind.startsWith('ask')).map(item => [item.kind, item.state ?? '', item.answer ?? '']), [['ask', '', ''], ['ask_closed', 'answered', ['develop']]]);
});

test('a closed question is told to the chat that asked as ADE\'s notice, never as the user\'s words', async t => {
  const r = await rig(t);
  const made = await r.call('ask_user', { question: '색은 "파랑"으로 할까요?', summary: '근거 한 줄', options: ['예', '아니오'], multiple: true });
  await r.route('orch/ask/dismiss', { id: r.entry.id, ask: made.ask });
  assert.equal(r.orchChat.sent.length, 1);
  assert.equal(r.orchChat.sent[0].by, 'ade');
  assert.equal(r.orchChat.sent[0].text, dismissText(`tag-${r.entry.chatId}`, { question: '색은 "파랑"으로 할까요?' }));
  assert.match(r.orchChat.sent[0].text, /^\[ADE orchestration #tag-[\w-]+\] ADE wrote this notice, not the user\.\n- The user closed your question "색은 '파랑'으로 할까요\?" without answering\./);
  assert.equal(await r.inbox.count(r.entry.id), 0);
  await assert.rejects(r.route('orch/ask/dismiss', { id: r.entry.id, ask: made.ask }), { code: 'NOT_FOUND' });
  assert.equal(answerText({ question: '첫 줄\n둘째 줄', answer: ['a', 'b'] }), '> 첫 줄 둘째 줄\n\na, b');
});

test('a runner\'s question shows who asks, and its answer goes to the runner', async t => {
  const r = await rig(t), one = await r.runner();
  one.chat.sent.length = 0;
  await assert.rejects(r.call('ask_user', { question: '?' }, { ...one.caller, chatId: 'someone-else' }), { code: 'FORBIDDEN' }, 'only a runner of this orchestrator');
  const made = await r.call('ask_user', { question: '테스트 계정을 써도 되나요?', summary: '근거 한 줄', options: ['예', '아니오'] }, one.caller);
  const list = await r.inbox.list(r.entry.id);
  assert.deepEqual(list.asks[0].from, { kind: 'runner', id: one.id, title: '로그인', agent: 'claude', root: r.allowed });
  assert.deepEqual(r.notices().filter(item => item.kind === 'needs').at(-1), { kind: 'needs', orchId: r.entry.id, title: '오케', reason: 'question', runner: '로그인', detail: '테스트 계정을 써도 되나요?' });
  const seen = await r.call('overview');
  assert.equal(seen.runners[0].asked, '테스트 계정을 써도 되나요?', 'the orchestrator knows the runner waits for the user');
  assert.equal(seen.asked, undefined);

  // The runner works on something else in a turn that takes a message: the answer is steered in.
  one.chat.work();
  await r.inbox.answer(r.entry.id, made.ask, ['예']);
  assert.deepEqual(one.chat.sent, [{ text: '> 테스트 계정을 써도 되나요?\n\n예', steer: true }]);
  assert.deepEqual(r.orchChat.sent, [], 'the orchestrator is not woken for it');

  for (let at = 0; at < ASKS.perChat; at++) await r.call('ask_user', { question: `질문 ${at}` }, one.caller);
  const extra = await r.call('ask_user', { question: '하나 더' }, one.caller);
  assert.equal(extra.queued, 1, 'a chat at its limit is not refused: its question waits in line');
  assert.equal((await r.inbox.list(r.entry.id)).asks.length, ASKS.perChat, 'it is not a card yet');
});

test('a question that finds the cards full waits in line and becomes a card when a place frees up', async t => {
  const r = await rig(t), one = await r.runner(), two = await r.runner();
  const first = [];
  for (let at = 0; at < ASKS.perChat; at++) first.push(await r.call('ask_user', { question: `첫째 ${at}` }, one.caller));
  const waits = [await r.call('ask_user', { question: '대기 하나', summary: '근거 한 줄', options: ['예', '아니오'] }, one.caller), await r.call('ask_user', { question: '대기 둘' }, one.caller)];
  assert.deepEqual(waits.map(item => item.queued), [1, 2]);
  assert.match(waits[0].note, /number 1 in line/);
  assert.equal((await r.call('ask_user', { question: '대기 하나' }, one.caller)).queued, 1, 'asked twice: the same place in line');
  // Another chat is not held back by the first one's limit.
  const other = await r.call('ask_user', { question: '다른 채팅' }, two.caller);
  assert.equal(other.queued, undefined);
  assert.equal(await r.inbox.count(r.entry.id), ASKS.perChat + 1, 'the line does not count as cards');
  assert.equal((await r.inbox.list(r.entry.id)).queued, 2);
  assert.equal((await r.route('orch/inbox', { id: r.entry.id })).queued, 2);
  assert.ok((await r.call('overview')).runners.find(item => item.id === one.id).asked, 'the orchestrator sees that the runner waits for the user');
  const notified = r.notices().filter(item => item.kind === 'needs').length;
  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: waits[0].ask, answer: ['예'] }), { code: 'NOT_FOUND' }, 'a question in line cannot be answered yet');
  assert.equal((await r.store.ledger(r.entry.id)).asks.find(item => item.id === waits[0].ask).state, 'queued');

  one.chat.sent.length = 0;
  await r.route('orch/ask/answer', { id: r.entry.id, ask: first[0].ask, answer: ['됨'] });
  const list = await r.inbox.list(r.entry.id);
  assert.deepEqual(list.asks.map(item => item.question), ['첫째 1', '첫째 2', '첫째 3', '첫째 4', '대기 하나', '다른 채팅'], 'the oldest in line is a card now, kept in the order it was asked');
  assert.equal(list.queued, 1);
  assert.equal(list.asks.find(item => item.question === '대기 하나').options.length, 2, 'its choices came with it');
  assert.deepEqual(one.chat.sent, [{ text: '> 첫째 0\n\n됨' }], 'the answer goes to the one who asked, as ever');
  assert.deepEqual(r.notices().filter(item => item.kind === 'needs').slice(notified), [{ kind: 'needs', orchId: r.entry.id, title: '오케', reason: 'question', runner: '로그인', detail: '대기 하나' }], 'the card that came off the line is told like a new one');

  // A close frees a place too, and what was in line is answered and closed like any card: its asker is told.
  one.chat.sent.length = 0;
  await r.route('orch/ask/dismiss', { id: r.entry.id, ask: first[1].ask });
  assert.ok((await r.inbox.list(r.entry.id)).asks.some(item => item.question === '대기 둘'));
  assert.equal((await r.inbox.list(r.entry.id)).queued, 0);
  assert.match(one.chat.sent[0].text, /closed your question "첫째 1"/);
  await r.route('orch/ask/answer', { id: r.entry.id, ask: waits[0].ask, answer: ['아니오'] });
  assert.deepEqual(one.chat.sent.at(-1), { text: '> 대기 하나\n\n아니오' });
  await r.route('orch/ask/dismiss', { id: r.entry.id, ask: waits[1].ask });
  assert.match(one.chat.sent.at(-1).text, /closed your question "대기 둘"/);
  const kinds = (await r.store.readJournal(r.entry.id)).filter(item => item.kind.startsWith('ask')).map(item => item.kind);
  assert.ok(kinds.includes('ask_promoted'));
});

test('the cards of the whole orchestrator are full: more wait in line, and only a full line refuses', async t => {
  const r = await rig(t), runners = [];
  for (let at = 0; at < 4; at++) runners.push(await r.runner());
  const [last, ...holders] = [runners.at(-1), ...runners.slice(0, 3)];
  for (const who of holders) for (let at = 0; at < ASKS.perChat; at++) await r.call('ask_user', { question: `${who.id} ${at}` }, who.caller);
  for (let at = 0; at < ASKS.perChat; at++) await r.call('ask_user', { question: `오케 ${at}` });
  assert.equal((await r.inbox.list(r.entry.id)).asks.length, ASKS.open, 'every card is taken');
  const lined = [];
  for (let at = 0; at < ASKS.queuedPerChat; at++) lined.push((await r.call('ask_user', { question: `줄 ${at}` }, last.caller)).queued);
  assert.deepEqual(lined, Array.from({ length: ASKS.queuedPerChat }, (_, at) => at + 1));
  await assert.rejects(r.call('ask_user', { question: '줄이 길다' }, last.caller), { code: 'ASK_LIMIT' }, 'one chat cannot fill the line');
  // The other chats fill it to its end.
  for (const who of holders) for (let at = 0; at < ASKS.queuedPerChat; at++) await r.call('ask_user', { question: `${who.id} 줄 ${at}` }, who.caller);
  for (let at = 0; at < ASKS.queuedPerChat; at++) await r.call('ask_user', { question: `오케 줄 ${at}` });
  assert.equal((await r.inbox.list(r.entry.id)).queued, ASKS.queued);
  await assert.rejects(r.call('ask_user', { question: '넘침' }), { code: 'ASK_LIMIT', message: /50 more wait in line/ }, 'a full line refuses');
  assert.ok((await r.call('overview')).runners.find(item => item.id === last.id).asked, 'a runner that waits only in line counts as waiting for the user');

  // A runner that gave up its cards frees places, which go to the line, oldest first.
  await r.inbox.dropRunner(r.entry.id, holders[0].id);
  let list = await r.inbox.list(r.entry.id);
  assert.equal(list.asks.length, ASKS.open);
  assert.equal(list.queued, ASKS.queued - ASKS.queuedPerChat - ASKS.perChat, 'its own line is gone, and five of the others came up');
  assert.deepEqual(list.asks.filter(item => /^줄 /.test(item.question)).map(item => item.question), Array.from({ length: ASKS.perChat }, (_, at) => `줄 ${at}`), 'the first in line came up first');
  // A retired runner leaves the line too.
  await r.inbox.dropRunner(r.entry.id, last.id);
  list = await r.inbox.list(r.entry.id);
  assert.equal(list.asks.every(item => item.from.kind !== 'runner' || item.from.id !== last.id), true);
  assert.equal(list.asks.length, ASKS.open - ASKS.perChat, 'the other chats are at their own limit, so nobody in line may take the freed places');
  assert.equal(list.queued, ASKS.queued - ASKS.queuedPerChat - ASKS.perChat - ASKS.perChat);
});

test('a ledger written before the line existed reads as before', async t => {
  const r = await rig(t);
  const made = await r.call('ask_user', { question: '어느 쪽?' });
  const old = await r.store.ledger(r.entry.id);
  assert.ok(!old.asks.some(item => item.state === 'queued') && old.asks[0].state === 'open');
  assert.deepEqual(await r.inbox.list(r.entry.id), { id: r.entry.id, rev: old.rev, approvals: [], asks: [(await r.inbox.list(r.entry.id)).asks[0]], queued: 0 });
  await r.inbox.answer(r.entry.id, made.ask, ['왼쪽']);
});

test('an answer a busy chat cannot take is kept until its turn ends; a parked runner is continued; a retired one drops its questions', async t => {
  const r = await rig(t), one = await r.runner('cursor');
  one.chat.sent.length = 0;
  const made = await r.call('ask_user', { question: '계속할까요?' }, one.caller);
  one.chat.work();
  await r.inbox.answer(r.entry.id, made.ask, ['네, 계속']);
  assert.deepEqual(one.chat.sent, [], 'this agent takes no message mid-turn');
  assert.equal((await r.store.ledger(r.entry.id)).asks[0].delivered, false);
  assert.equal(await r.inbox.count(r.entry.id), 0, 'the card is gone for the user all the same');
  one.chat.rest();
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'result', status: 'success' });
  await r.settled();
  assert.deepEqual(one.chat.sent, [{ text: '> 계속할까요?\n\n네, 계속' }]);
  assert.equal((await r.store.ledger(r.entry.id)).asks[0].delivered, true);

  // Parked while its question waits: the answer opens its session again.
  const second = await r.call('ask_user', { question: '어느 쪽?' }, one.caller);
  await r.call('runner_close', { runner: one.id });
  assert.equal((await r.inbox.list(r.entry.id)).asks.length, 1, 'a parked runner can still be answered');
  await r.inbox.answer(r.entry.id, second.ask, ['왼쪽']);
  assert.equal((await r.store.ledger(r.entry.id)).runners[0].state, 'live');
  assert.equal(r.projects.get('p-allowed').chats.get(one.id).sent.at(-1).text, '> 어느 쪽?\n\n왼쪽');

  // Retired: nobody is left to read an answer.
  await r.call('ask_user', { question: '마지막?' }, one.caller);
  await r.call('runner_close', { runner: one.id, archive: true });
  assert.equal(await r.inbox.count(r.entry.id), 0);
  assert.equal((await r.store.ledger(r.entry.id)).asks.at(-1).state, 'dismissed');

  // After a restart of the server, what was kept is delivered.
  const third = await r.call('ask_user', { question: '오케 질문' });
  r.orchChat.refuse = true;
  await r.inbox.answer(r.entry.id, third.ask, ['답']);
  assert.equal((await r.store.ledger(r.entry.id)).asks.at(-1).delivered, false);
  r.orchChat.refuse = false;
  await r.inbox.recover();
  assert.equal(r.orchChat.sent.at(-1).text, '> 오케 질문\n\n답');
});

test('the runners\' approvals are gathered with what a card needs, and each change is told to the windows', async t => {
  const r = await rig(t), one = await r.runner();
  r.changes.length = 0;
  const approval = { requestId: 'req-1', tool: 'Bash', input: { command: 'rm -rf build' }, suggestions: [] };
  one.chat.approvals.push(approval);
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'approval', phase: 'request', requestId: 'req-1', tool: 'Bash' });
  await r.settled();
  assert.deepEqual(r.notices(), [{ kind: 'needs', orchId: r.entry.id, title: '오케', runner: '로그인', reason: 'approval', detail: 'Bash' }]);
  const list = await r.inbox.list(r.entry.id);
  assert.deepEqual(list.approvals, [{ runner: { id: one.id, title: '로그인', agent: 'claude', projectId: 'p-allowed', chatId: one.id, root: r.allowed, cwd: r.allowed }, permissionMode: 'auto', modes: ['default', 'auto'], approval }]);
  assert.equal((await r.route('orch/state', {})).orchestrators[0].needs, 1);

  // A tool question of the runner is a question to the user too.
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'approval', phase: 'request', requestId: 'req-2', tool: 'AskUserQuestion', questions: [{ id: 'q', prompt: '어느 DB?' }] });
  await r.settled();
  assert.deepEqual(r.notices().at(-1), { kind: 'needs', orchId: r.entry.id, title: '오케', runner: '로그인', reason: 'question', detail: '어느 DB?' });

  // Answered in the window (chat/approve): the count is read again, with nothing to notify about.
  one.chat.approvals.length = 0; r.changes.length = 0;
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'approval', phase: 'answer', requestId: 'req-1' });
  await r.settled();
  assert.deepEqual(r.changes, [[]]);
  assert.equal(await r.inbox.count(r.entry.id), 0);

  // A chat of no orchestrator is none of this module's business.
  r.projects.get('p-allowed').chats.set('plain', { role: () => '', orch: () => '' });
  r.changes.length = 0;
  r.inbox.onChatEvent('p-allowed', 'plain', { kind: 'approval', phase: 'request', requestId: 'x', tool: 'Bash' });
  await r.settled();
  assert.deepEqual(r.changes, []);
});

test('a turn that fails, and an orchestrator that comes to rest, are worth a notification', async t => {
  const r = await rig(t), one = await r.runner();
  r.changes.length = 0;
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'result', status: 'failed', text: 'API 오류' });
  await r.settled();
  assert.deepEqual(r.notices(), [{ kind: 'failed', orchId: r.entry.id, title: '오케', runner: '로그인', reason: 'error', detail: 'API 오류' }]);
  r.changes.length = 0;
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'result', status: 'interrupted' });
  r.inbox.onChatEvent('p-allowed', one.id, { kind: 'result', status: 'success' });
  await r.settled();
  assert.deepEqual(r.notices(), [], 'a runner\'s turn is not the user\'s business: its orchestrator is told (wake.js)');

  // The orchestrator ends its turn while a runner still works: not done yet.
  one.chat.work();
  r.orchChat.say('러너에게 맡겼습니다.\n자세한 내용');
  r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.settled();
  assert.deepEqual(r.notices(), []);
  one.chat.rest();
  r.orchChat.say('로그인 수정이 끝났습니다.\n보고서를 확인하세요.');
  r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.settled();
  assert.deepEqual(r.notices(), [{ kind: 'done', orchId: r.entry.id, title: '오케', reason: 'done', detail: '로그인 수정이 끝났습니다.' }]);
  // With a question open, the user is already told what waits.
  await r.call('ask_user', { question: '배포할까요?' });
  r.changes.length = 0;
  r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' });
  await r.settled();
  assert.deepEqual(r.notices(), []);
});

test('a runner is told how ADE\'s notices look, with its own secret tag', () => {
  const runner = chatPrompt(false, false, 'claude', false, false, false, 'tag9', 'runner'), orchestrator = chatPrompt(false, false, 'claude', false, false, false, 'tag9', 'orchestrator');
  assert.match(runner, /ADE's own notices to you \(for example that the user closed a question of yours without answering\) start with the exact tag \[ADE orchestration #tag9\]/);
  assert.match(orchestrator, /ADE's own notices about your runners start with the exact tag \[ADE orchestration #tag9\]/);
  assert.match(runner, /answer arrives later as the user's message/);
  assert.doesNotMatch(chatPrompt(false, false, 'claude', false, false, false, '', 'runner'), /ADE orchestration #/);
});

test('what a window says about an event: who, what, and which sound', () => {
  assert.deepEqual(orchNotice({ kind: 'needs', orchId: 'o', title: '오케', runner: '로그인', reason: 'approval', detail: 'Bash' }), { title: '오케 - 확인 필요', body: '로그인: Bash 실행 승인', sound: 'attention' });
  assert.deepEqual(orchNotice({ kind: 'needs', orchId: 'o', title: '오케', reason: 'question', detail: '어느 브랜치?' }), { title: '오케 - 확인 필요', body: '어느 브랜치?', sound: 'attention' });
  assert.deepEqual(orchNotice({ kind: 'failed', orchId: 'o', title: '오케', runner: '로그인', reason: 'stalled', detail: '12' }), { title: '오케 - 러너 멈춤', body: '로그인: 12분째 출력이 없습니다.', sound: 'attention' });
  assert.deepEqual(orchNotice({ kind: 'failed', orchId: 'o', title: '오케', runner: '로그인', reason: 'error', detail: 'API 오류' }), { title: '오케 - 러너 실패', body: '로그인: API 오류', sound: 'attention' });
  assert.deepEqual(orchNotice({ kind: 'failed', orchId: 'o', title: '', reason: 'error' }), { title: '오케스트레이터 - 응답 실패', body: '턴이 실패로 끝났습니다.', sound: 'attention' });
  assert.deepEqual(orchNotice({ kind: 'done', orchId: 'o', title: '오케', reason: 'done', detail: '끝났습니다.' }), { title: '오케 - 작업 완료', body: '끝났습니다.', sound: 'done' });
  for (const notice of [orchNotice({ kind: 'needs', orchId: 'o', title: 't', runner: 'r', reason: 'approval', detail: 'd' }), orchNotice({ kind: 'done', orchId: 'o', title: 't' })]) assert.doesNotMatch(notice.title + notice.body, /·/, 'no middle dot in what the user reads');
  assert.equal(isOrchEvent({ kind: 'needs', orchId: 'o', title: 't' }), true);
  assert.deepEqual(orchNotice({ kind: 'usage', orchId: 'o', title: '오케', reason: 'limit', detail: '비용 $5.00' }), { title: '오케 - 사용 제한', body: '비용 $5.00', sound: 'attention' });
  for (const bad of [null, {}, { kind: 'spend', orchId: 'o', title: 't' }, { kind: 'needs', title: 't' }]) assert.equal(isOrchEvent(bad), false);
});

test('the cards are decision cards inside their topic\'s card, and each kind of notification has its switch', async () => {
  const read = file => fs.readFile(new URL(`../apps/web/src/${file}`, import.meta.url), 'utf8');
  const decisions = await read('orchestration/Decisions.tsx'), board = await read('orchestration/TopicBoard.tsx'), shell = await read('main.tsx'), view = await read('orchestration/OrchestrationView.tsx');
  assert.match(decisions, /api\('chat\/approve', \{ projectId: approval\.runner\.projectId, id: approval\.runner\.chatId, requestId: key/, 'an approval is answered in the runner\'s own chat');
  assert.match(decisions, /api\('orch\/ask\/answer', \{ id: orch\.id, ask: ask\.id, answer: value \}\)/, 'a choice answers in one click');
  assert.match(view, /useInbox\(current, state, report\)/, 'the screen reads the cards once and every card list shares them');
  assert.match(board, /<TurnList \{\.\.\.deck\} turns=\{topic\.turns\}/, 'a topic\'s card shows its decisions inside it');
  assert.doesNotMatch(board, /오케스트레이터가 묻는 것/, 'no section of its own for the orchestrator\'s questions');
  assert.match(shell, /if \(!settings\.orchestration\.notify\[event\.kind\]\) return;/);
  assert.match(shell, /if \(!orchHere\) return;\n    return onOrchEvent/, 'wherever the mode is offered (a remote device too, docs/ORCHESTRATOR.md "원격과 폰")');
});

test('a question is a one-line title with its detail in fields: a long title is refused, links and the task it is about are kept', async t => {
  const r = await rig(t);
  await assert.rejects(r.call('ask_user', { question: '가'.repeat(81) }), { code: 'INVALID_INPUT' }, 'a title is one line, not a sentence with reasons');
  await assert.rejects(r.call('ask_user', { question: '시작 메시지 순서', summary: '나'.repeat(141) }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('ask_user', { question: '시작 메시지 순서', links: [{ label: '나쁜 주소', url: 'javascript:alert(1)' }] }), { code: 'INVALID_INPUT' }, 'only https pages');
  await assert.rejects(r.call('ask_user', { question: '시작 메시지 순서', links: [{ label: '아무 데도 아님' }] }), { code: 'INVALID_INPUT' });
  const made = await r.call('ask_user', {
    question: '시작 메시지 순서 바꾸기', summary: '캐시 적중이 56%에서 오를 수 있어요', facts: [{ label: '지금', value: '56%' }],
    links: [{ label: '참고 글', url: 'https://example.com/a' }], options: [{ label: '바꾸기', description: '공통 부분을 앞으로', recommended: true }, { label: '그대로', description: '지금 순서 유지' }], detail: '## 배경\n길게 쓰는 곳'
  });
  const [card] = (await r.route('orch/inbox', { id: r.entry.id })).asks;
  assert.equal(card.id, made.ask);
  assert.equal(card.question, '시작 메시지 순서 바꾸기');
  assert.equal(card.summary, '캐시 적중이 56%에서 오를 수 있어요');
  assert.deepEqual(card.facts, [{ label: '지금', value: '56%' }]);
  assert.deepEqual(card.links, [{ label: '참고 글', url: 'https://example.com/a' }]);
  assert.equal(card.options[0].recommended, true);
  // Free words are an answer to a question with choices too.
  await r.route('orch/ask/answer', { id: r.entry.id, ask: made.ask, answer: ['둘 다 말고 앞부분만 줄이기'] });
  assert.match(r.orchChat.sent.at(-1).text, /둘 다 말고 앞부분만 줄이기$/);
});

test('an orchestrator with tasks on the board must say which work a question is about: the card sits inside that work, finished or not', async t => {
  const r = await rig(t);
  // No task yet: nothing to name, the question is asked as it is.
  const first = await r.call('ask_user', { question: '어디에 만들까요?' });
  const task = { id: 'task-login', title: '로그인', status: 'active', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 1 };
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.push(task); });
  await assert.rejects(r.call('ask_user', { question: '로그인 수정(PR #1)을 병합할까요?' }), { code: 'INVALID_INPUT', message: /Say which work/ }, 'left out: refused, not left to float apart');
  const asked = await r.call('ask_user', { question: '로그인 수정(PR #1)을 병합할까요?', task: 'task-login' });
  const cards = (await r.route('orch/inbox', { id: r.entry.id })).asks;
  assert.equal(cards.find(ask => ask.id === asked.ask).taskId, 'task-login', 'the card names its task');
  assert.equal(cards.find(ask => ask.id === first.ask).taskId, undefined);
  await r.store.mutate(r.entry.id, ledger => { Object.assign(ledger.tasks[0], { status: 'done', closedAt: 2 }); });
  const late = await r.call('ask_user', { question: '로그인 수정 결과 확인', task: 'task-login' });
  assert.equal((await r.route('orch/inbox', { id: r.entry.id })).asks.find(ask => ask.id === late.ask).taskId, 'task-login', 'a finished task takes a question too');
  const none = await r.call('ask_user', { question: '배포 일정은 어떻게 할까요?', task: 'none' });
  assert.equal((await r.route('orch/inbox', { id: r.entry.id })).asks.find(ask => ask.id === none.ask).taskId, undefined, '"none": about no work');
  // A runner's question is about its own task, whatever it says.
  const run = await r.runner();
  assert.ok((await r.call('ask_user', { question: '계정을 써도 되나요?' }, run.caller)).ask);
});

test('ask_user: a question with choices holds its grounds, a text that sends the user to a report needs its blocks, and "(권장)" in the words is the flag', async t => {
  const r = await rig(t);
  await assert.rejects(r.call('ask_user', { question: '병합할까요?', options: ['병합', '보류'] }), { code: 'INVALID_INPUT', message: /must hold what decides it/ });
  const task = { id: 'task-pr', title: '화면 수정', status: 'done', steps: [], runnerIds: [], reportIds: ['rep-12345678'], createdAt: 1, updatedAt: 1, closedAt: 2 };
  await r.store.mutate(r.entry.id, ledger => { ledger.tasks.push(task); });
  const ask = { question: '화면 수정(PR #1)을 병합할까요?', task: 'task-pr', summary: '화면은 확인했어요', detail: '전·후 화면은 보고서에 있습니다.', options: [{ label: '병합 (권장)', description: '지금 병합' }, { label: '보류' }] };
  await assert.rejects(r.call('ask_user', ask), { message: /Your text sends the user to a report/ }, 'a pointer is no content');
  const made = await r.call('ask_user', { ...ask, detail: '전·후 화면은 보고서에 있습니다.', evidence: { report: 'rep-12345678', blocks: [2, 3] } });
  const card = (await r.route('orch/inbox', { id: r.entry.id })).asks.find(item => item.id === made.ask);
  assert.deepEqual(card.evidence, { report: 'rep-12345678', blocks: [2, 3] });
  assert.deepEqual(card.options.map(option => [option.label, option.recommended === true]), [['병합', true], ['보류', false]]);
  // The same words about a task with no report are plain words.
  const plain = await r.call('ask_user', { question: '보고서 형식을 바꿀까요?', task: 'none', detail: '보고서 형식 이야기입니다.', options: ['예', '아니오'] });
  assert.ok(plain.ask);
});
// What the user says to the orchestrator about a task is work for it, so the task is in progress until the orchestrator's turn that takes it up ends: a finished
// task the orchestrator is still acting on (merging after "병합", doing a redo) must not look finished.
test('a task the orchestrator is taking up an answer about is in progress until its turn ends', async t => {
  const r = await rig(t);
  const id = r.entry.id, tasks = async () => (await r.store.ledger(id)).tasks;
  await r.store.mutate(id, ledger => { ledger.tasks.push({ id: 'task-merge', title: 'PR 병합', status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 2, closedAt: 2, summary: '올렸어요' }, { id: 'task-other', title: '다른 일', status: 'done', steps: [], runnerIds: [], reportIds: [], createdAt: 1, updatedAt: 2, closedAt: 2 }); });
  r.tick(10);
  assert.equal((await r.inbox.following(id, await tasks())).size, 0, 'nothing was said: nothing is followed');
  const made = await r.call('ask_user', { question: 'PR을 병합할까요?', task: 'task-merge', summary: '검사는 모두 통과했어요', options: ['병합', '보류'] });
  await r.inbox.answer(id, made.ask, ['병합']);
  r.tick(10);
  assert.deepEqual([...await r.inbox.following(id, await tasks())], ['task-merge'], 'answered: its task is being taken up, the other is not');
  assert.equal((await tasks()).find(task => task.id === 'task-merge').status, 'done', 'the task itself stays as the orchestrator left it');
  // The orchestrator is in a turn: still in progress, however old the answer.
  r.orchChat.work(); r.tick(5 * 60_000);
  assert.equal((await r.inbox.following(id, await tasks())).size, 1);
  // Its turn ends: it took the answer up, and nothing more is claimed for the task.
  r.orchChat.rest(); r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' }); await r.settled();
  assert.equal((await r.inbox.following(id, await tasks())).size, 0, 'the turn ended: the task is what it is again');
  // A word about a result (the screen tells the server once a conversation took it) is the same; a task that is gone is no error.
  r.tick(10);
  assert.deepEqual(await r.inbox.follow(id, 'task-other'), { marked: true });
  assert.deepEqual(await r.inbox.follow(id, 'nope'), { marked: false });
  assert.deepEqual([...await r.inbox.following(id, await tasks())], ['task-other']);
  // The user then writes something that is about no task: the orchestrator works on it, and no finished task shows as in progress.
  r.inbox.onChatEvent('home', r.entry.chatId, { kind: 'result', status: 'success' }); await r.settled(); r.tick(10);
  r.orchChat.work(); r.tick(1000);
  assert.equal((await r.inbox.following(id, await tasks())).size, 0, 'an unrelated turn marks no finished task');
  r.orchChat.rest(); r.tick(10);
  await r.inbox.follow(id, 'task-other'); r.tick(10);
  // An orchestrator that never answers does not keep it in progress for ever.
  r.tick(FOLLOW_MS + 1);
  assert.equal((await r.inbox.following(id, await tasks())).size, 0);
  // A runner's own question is the runner's work (its status says so), not the orchestrator's.
  const worker = await r.runner(), mine = await r.call('ask_user', { question: '어느 쪽?', summary: '근거 한 줄', options: ['왼쪽', '오른쪽'] }, worker.caller);
  await r.inbox.answer(id, mine.ask, ['왼쪽']);
  assert.equal((await r.inbox.following(id, await tasks())).size, 0);
});
