// Handing chats to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): a chat of the user's becomes a runner and goes on in its tab, the
// orchestrator is told what it now watches, and the user's conversation is never closed or deleted by the orchestration mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestions, SUGGEST } from '../apps/local-server/src/orchestration/suggest.js';
import { chatPrompt, ADOPTED_RUNNER_PROMPT, RUNNER_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { orchRig } from './orchestration-helpers.mjs';

async function tabs(r, count = 2) {
  const project = r.projectAt(r.other), chats = [];
  for (let i = 0; i < count; i++) {
    const chat = r.fakeChat(project, `chat-${i}`, { agent: 'claude' });
    chat.asked = [{ text: `요청 ${i}-1`, at: r.now() - 2000 }, { text: `요청 ${i}-2`, at: r.now() - 1000 }];
    chat.storedEvents().push(...chat.asked.map(item => ({ kind: 'user', ...item })));
    await chat.rename(`탭 ${i}`);
    chats.push(chat);
  }
  return { project, chats };
}

test('handing a chat over makes an orchestrator for its project, the chat and the ticked ones its runners, each on a task', async t => {
  const r = await orchRig(t);
  const { project, chats } = await tabs(r, 3);
  chats[0].work();
  const done = await r.route('orch/promote', { projectId: project.id, chatId: 'chat-0', attach: ['chat-1', 'chat-0', 'nope'] });
  assert.equal(done.made, true);
  assert.deepEqual(done.runners, ['chat-0', 'chat-1'], 'the chat itself first; an unknown chat is skipped');
  const entry = await r.store.get(done.orchId), config = await r.store.config(done.orchId), ledger = await r.store.ledger(done.orchId);
  assert.equal(entry.title, 'other', 'named after the project');
  assert.deepEqual(config.projects, [r.other], 'the user\'s click is the consent: the project is the orchestrator\'s');
  assert.deepEqual(ledger.runners.map(item => [item.id, item.adopted, item.state, item.title]), [['chat-0', true, 'live', '탭 0'], ['chat-1', true, 'live', '탭 1']]);
  assert.deepEqual(ledger.tasks.map(item => [item.title, item.status, item.runnerIds]), [['탭 0', 'active', ['chat-0']], ['탭 1', 'active', ['chat-1']]]);
  assert.deepEqual([chats[0].role(), chats[0].adopted(), chats[2].role()], ['runner', true, ''], 'the chat that was not ticked stays the user\'s');
  assert.equal(r.runners.isRunner(project.id, 'chat-0'), true);
  // The orchestrator hears it from ADE, with what the user asked of each chat.
  const told = r.projects.get('home').chats.get(entry.chatId).sent.at(-1);
  assert.equal(told.by, 'ade');
  assert.match(told.text, /^\[ADE orchestration #tag-[^\]]+\] ADE wrote this notice, not the user\./);
  assert.match(told.text, /runner chat-0 "탭 0" \(working now\)[^\n]*1\) 요청 0-1/);
  assert.match(told.text, /Do not start their work again/);

  // A second hand-over goes to the orchestrator the user picks.
  const again = await r.route('orch/promote', { projectId: project.id, chatId: 'chat-2', orchId: done.orchId });
  assert.deepEqual([again.made, again.orchId, (await r.store.ledger(done.orchId)).runners.length], [false, done.orchId, 3]);
  await assert.rejects(r.route('orch/promote', { projectId: project.id, chatId: 'chat-2', orchId: done.orchId }), { code: 'INVALID_INPUT' }, 'a runner already');
  const cursor = r.fakeChat(project, 'chat-c', { agent: 'cursor' });
  await assert.rejects(r.route('orch/promote', { projectId: project.id, chatId: 'chat-c' }), { code: 'INVALID_INPUT' }, 'a Cursor chat takes no role yet');
  assert.equal(cursor.role(), '');
});

test('a chat at rest that answered its request goes on the board as a done task, quietly; one asking or at work stays open', async t => {
  const r = await orchRig(t);
  const { project, chats } = await tabs(r, 3);
  const reply = (chat, text) => chat.storedEvents().push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], at: r.now() }, { kind: 'result', status: 'success', at: r.now() });
  reply(chats[0], '오타를 고쳤습니다.\n자세한 내용은 아래와 같습니다.');
  reply(chats[1], '어느 파일을 고칠까요?');
  chats[2].work();
  const before = r.changes.length;
  const done = await r.route('orch/promote', { projectId: project.id, chatId: 'chat-0', attach: ['chat-1', 'chat-2'] });
  const ledger = await r.store.ledger(done.orchId);
  assert.deepEqual(ledger.tasks.map(item => [item.title, item.status, item.summary ?? null]), [['탭 0', 'done', '오타를 고쳤습니다.'], ['탭 1', 'active', null], ['탭 2', 'active', null]]);
  assert.ok(!r.changes.slice(before).flat().some(alert => alert.kind === 'done'), 'no "task done" alert for a hand-over');
  const told = r.projects.get('home').chats.get((await r.store.get(done.orchId)).chatId).sent.at(-1).text;
  assert.match(told, /runner chat-0 "탭 0" \(idle, its last request answered: ADE put its task on the board as done\)/);
  assert.match(told, /runner chat-1 "탭 1" \(idle\)/);
});

test('a handed-over chat is never closed or deleted: it is not parked when done, closing lets it go, and deleting the orchestrator leaves it', async t => {
  const r = await orchRig(t, { maxActive: 1 });
  const { project, chats } = await tabs(r, 2);
  const { orchId } = await r.route('orch/promote', { projectId: project.id, chatId: 'chat-0', attach: ['chat-1'] });
  const orch = { entry: await r.store.get(orchId) };
  // Two handed-over chats with a limit of one: they take a place only while they work.
  assert.equal((await r.runners.limits(orchId, {})).live, 0);
  chats[0].work();
  assert.equal((await r.runners.limits(orchId, {})).live, 1);
  chats[0].rest();
  // Done and idle: an ADE runner would be parked (its session closed); the user's tab chat stays as it is.
  await (await r.runnerCall(orch, 'chat-0'))('task_done', { summary: '끝냈습니다.' });
  r.runners.onChatEvent(project.id, 'chat-0', { kind: 'result', status: 'success' });
  await r.settled();
  assert.equal(chats[0].closed, null);
  assert.equal((await r.store.ledger(orchId)).runners.find(item => item.id === 'chat-0').state, 'live');

  // The orchestrator closes it: it stops being a runner, its chat stays open.
  const home = r.projects.get('home').chats.get(orch.entry.chatId), caller = { projectId: 'home', chatId: orch.entry.chatId, role: 'orchestrator', orch: orchId };
  const { callTool } = await import('../apps/local-server/src/orchestration/tools.js');
  await callTool(caller, 'runner_close', { runner: 'chat-0' });
  assert.deepEqual([chats[0].closed, chats[0].role(), (await r.store.ledger(orchId)).runners.find(item => item.id === 'chat-0').state], [null, '', 'parked']);
  // More work for it (its task is done, so the work is a task of its own) takes it back as a runner, in the same open tab.
  await assert.rejects(callTool(caller, 'runner_send', { runner: 'chat-0', message: '하나 더' }), { code: 'INVALID_INPUT' });
  await callTool(caller, 'runner_send', { runner: 'chat-0', message: '하나 더', new_task: { title: '하나 더' } });
  assert.deepEqual([chats[0].role(), chats[0].adopted(), chats[0].sent.at(-1).by], ['runner', true, 'plugin']);
  assert.ok(home);

  // The user takes it back: an ordinary chat again, the board keeps it retired, and the orchestrator sends it nothing more.
  await r.route('orch/detach', { projectId: project.id, chatId: 'chat-0' });
  assert.deepEqual([chats[0].role(), (await r.store.ledger(orchId)).runners.find(item => item.id === 'chat-0').detached], ['', true]);
  await assert.rejects(callTool(caller, 'runner_send', { runner: 'chat-0', message: '또' }), { code: 'DETACHED' });
  await assert.rejects(r.route('orch/detach', { projectId: project.id, chatId: 'chat-0' }), { code: 'INVALID_INPUT' });

  // Deleting the orchestrator ends ADE's runners, never the user's conversation.
  await r.route('orch/delete', { id: orchId });
  assert.deepEqual([chats[1].closed, chats[1].role()], [null, '']);
});

// One request of the user and the files the agent edited for it, as a chat's events.
const request = (text, files, tool = 'Edit') => [{ kind: 'user', text }, { kind: 'message', role: 'assistant', blocks: files.map((file, i) => ({ type: 'tool_use', id: `${text}-${i}`, name: tool, input: tool === 'Patch' ? { changes: [{ path: file }] } : { file_path: file } })) }];

test('the proposal comes only where orchestration does better: several chats at work at once, or unrelated jobs in one chat; never for a long run on one subject', async t => {
  const r = await orchRig(t);
  const { project, chats } = await tabs(r, 3);
  const none = suggestions([project], []);
  assert.ok([...none.values()].every(value => value === null), 'nothing works: nothing proposed');
  // The user asked for this: one chat kept busy with follow-ups on one subject is no reason, however many come in a short time.
  chats[0].work();
  chats[0].asked = Array.from({ length: 6 }, (_, i) => ({ text: `로그인 고쳐 줘 ${i}`, at: r.now() - 60_000 }));
  for (const [i, files] of [['src/login.js'], ['src/login.js', 'test/login.test.js'], ['src/session.js'], ['src/login.js'], ['src/login.css']].entries()) chats[0].storedEvents().push(...request(`로그인 ${i}`, files));
  assert.equal(suggestions([project], []).get(chats[0]), null, 'follow-ups on one subject come back to its files');
  // Unrelated jobs, one after another: the last four requests that edited files share none.
  for (const [i, files] of [['README.md'], ['src/export.js', 'test/export.test.js'], ['package.json'], ['.github/workflows/ci.yml']].entries()) chats[0].storedEvents().push(...request(`다른 일 ${i}`, files, i === 2 ? 'Patch' : 'Edit'));
  chats[0].storedEvents().push({ kind: 'user', text: '지금 몇 시야?' }, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '3시' }] });
  let shown = suggestions([project], []);
  assert.equal(shown.get(chats[0]).reason, 'varied', 'the card says why; a question that edits nothing is passed over');
  assert.equal(SUGGEST.varied, 4);
  assert.deepEqual(shown.get(chats[0]).candidates.map(item => item.chatId), ['chat-1', 'chat-2']);
  assert.equal(shown.get(chats[1]), null);
  chats[0].storedEvents().push(...request('패키지 또', ['package.json']));
  assert.equal(suggestions([project], []).get(chats[0]), null, 'back to a file of an earlier job: the jobs are related after all');
  // Three at work at once: each of them shows it, and an orchestrator that has the project is offered.
  chats[1].work(); chats[2].work();
  shown = suggestions([project], [{ id: 'o1', title: '오케', projects: [r.other] }]);
  assert.deepEqual(chats.map(chat => shown.get(chat)?.reason ?? null), ['together', 'together', 'together']);
  assert.deepEqual([shown.get(chats[1]).orchId, shown.get(chats[1]).orchTitle, shown.get(chats[1]).working], ['o1', '오케', 3]);
  await chats[2].setRole('runner', 'o1');
  assert.equal(suggestions([project], []).get(chats[0]), null, 'a runner does not count, so two at work are not enough');
  assert.equal(suggestions([{ ...project, internal: true }], []).size, 0, 'ADE\'s own projects never');
});

test('a handed-over runner keeps the user\'s blocks in its prompt and is told the user still reads it', () => {
  const runner = chatPrompt(true, true, 'claude', true, true, true, undefined, 'runner'), mine = chatPrompt(true, true, 'claude', true, true, true, undefined, 'runner', true);
  assert.ok(mine.includes(ADOPTED_RUNNER_PROMPT) && !runner.includes(ADOPTED_RUNNER_PROMPT));
  assert.match(ADOPTED_RUNNER_PROMPT, /The user handed this chat to an orchestrator/);
  assert.doesNotMatch(ADOPTED_RUNNER_PROMPT, /The user watches a board, not this chat/);
  assert.notEqual(ADOPTED_RUNNER_PROMPT, RUNNER_PROMPT);
  assert.ok(mine.length > runner.length, 'file chips and ui blocks stay for a chat the user reads');
});
