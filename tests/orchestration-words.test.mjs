// A runner is quoted only what the user typed about its work (apps/local-server/src/orchestration/words.js). The orchestrator's chat here is its events, as
// chat.js keeps them: the user's messages, ADE's own notices (`by`), and what the agent said.
import test from 'node:test';
import assert from 'node:assert/strict';
import { orchRig } from './orchestration-helpers.mjs';
import { userTurnsOf } from '../apps/local-server/src/user-words.js';

async function rig(t) {
  const r = await orchRig(t, { maxActive: 8 });
  const events = () => r.chat.storedEvents();
  const user = text => { r.tick(1000); events().push({ kind: 'user', text, at: r.now() }); };
  const notice = () => { r.tick(1000); events().push({ kind: 'user', text: '[ADE orchestration] A runner ended its turn.', by: 'ade', at: r.now() }); };
  const says = text => events().push({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }], at: r.now() });
  const chatOf = async id => r.chatAt((await r.store.ledger(r.entry.id)).runners.find(item => item.id === id).projectId, id);
  const start = async (title, args = {}) => {
    const made = await r.call('runner_start', { project: r.allowed, task: `${title} 작업`, new_task: { title, steps: [] }, ...args });
    return { ...made, chat: await chatOf(made.runner) };
  };
  return { r, user, notice, says, start, chatOf };
}
// What the header of the last message of a runner quotes, newest first.
const quoted = chat => [...chat.sent.at(-1).text.matchAll(/^ADE verified: (?:the user's latest message|an earlier message of the user's) about this task \([^)]*\): "(.*)"$/gm)].map(match => match[1]);

test('words about one task do not follow the runner of another', async t => {
  const { r, user, start } = await rig(t);
  user('A를 고치고 끝나면 병합까지 해 줘');
  const a = await start('A');
  assert.deepEqual(quoted(a.chat), ['A를 고치고 끝나면 병합까지 해 줘']);
  user('B를 조사해 줘');
  const b = await start('B');
  assert.deepEqual(quoted(b.chat), ['B를 조사해 줘'], 'the permission given for A is not quoted to B');
});

test('a follow-up sent in a turn ADE opened keeps what the user said about that task, and a later one adds the correction', async t => {
  const { r, user, notice, start } = await rig(t);
  user('A를 고치고 끝나면 병합까지 해 줘');
  const a = await start('A');
  user('B를 조사해 줘');
  await start('B');
  notice();
  await r.call('runner_send', { runner: a.runner, message: '검증했으니 병합해라' });
  assert.deepEqual(quoted(a.chat), ['A를 고치고 끝나면 병합까지 해 줘']);
  user('A는 병합하지 말고 PR만 열어');
  await r.call('decision_log', { decision: 'A는 PR까지만', task_id: a.task });
  notice();
  await r.call('runner_send', { runner: a.runner, message: 'PR만 열어라' });
  assert.deepEqual(quoted(a.chat), ['A는 병합하지 말고 PR만 열어', 'A를 고치고 끝나면 병합까지 해 줘'], 'the correction noted on the task goes along');
});

test('a card answer belongs to the card\'s task, with what was typed when it was asked; it reaches new work of the turn, not another task', async t => {
  const { r, user, notice, says, start } = await rig(t);
  user('C의 구조를 조사해 알려 줘');
  const c = await start('C');
  user('D를 만들어 줘');
  const d = await start('D');
  notice();
  const { ask } = await r.call('ask_user', { task: c.task, question: 'C 조사에서 먼저 고칠 곳', summary: '두 곳 중 하나', options: [{ label: '1번' }, { label: '2번' }] });
  says('C 결과를 카드로 올렸습니다.');
  await r.inbox.answer(r.entry.id, ask, ['1번']);
  user(r.chat.sent.at(-1).text); // the answer arrives in the orchestrator's chat as the user's message
  const fix = await start('C 1번 고치기');
  assert.equal(quoted(fix.chat).length, 1);
  assert.match(quoted(fix.chat)[0], /C 조사에서 먼저 고칠 곳 1번$/);
  await r.call('runner_send', { runner: d.runner, message: 'D를 이어서 해라', wait_reason: '같은 일' });
  assert.deepEqual(quoted(d.chat).filter(text => text.includes('C 조사')), [], 'another task acted on in the same turn gets none of it');
  await r.call('runner_send', { runner: c.runner, message: '카드 답대로 해라' });
  assert.deepEqual(quoted(c.chat).map(text => (text.includes('1번') ? 'answer' : text)), ['answer', 'C의 구조를 조사해 알려 줘']);
});

test('a message that names a result belongs to that task, also when the orchestrator did nothing on it in that turn', async t => {
  const { r, user, notice, start } = await rig(t);
  user('E를 만들어 줘');
  const e = await start('E');
  const named = `「E」 결과(작업 ${e.task.slice(0, 8)})에 대해 묻습니다: 이건 병합해도 된다`;
  user(named);
  user('F를 만들어 줘');
  const f = await start('F');
  notice();
  await r.call('runner_send', { runner: e.runner, message: '병합해라' });
  assert.deepEqual(quoted(e.chat), [named, 'E를 만들어 줘']);
  assert.deepEqual(quoted(f.chat), ['F를 만들어 줘']);
});

test('words given before the orchestrator asked back go on with the reply; a question it did not ask back on does not', async t => {
  const { user, says, start } = await rig(t);
  user('지금 비용이 얼마야?');
  says('3달러입니다.');
  user('G를 고치고 병합까지 해');
  says('G의 어느 화면인가요?');
  user('설정 화면');
  const g = await start('G');
  assert.deepEqual(quoted(g.chat), ['설정 화면', 'G를 고치고 병합까지 해']);
});

test('an amendment held for a working runner carries its task\'s words only', async t => {
  const { r, user, start } = await rig(t);
  user('H를 만들어 줘');
  const h = await start('H');
  user('I를 만들어 줘');
  await start('I');
  h.chat.work();
  user('H에는 다크 모드도 넣어');
  assert.equal((await r.call('runner_amend', { runner: h.runner, message: '다크 모드도 넣어라', impact: 'adds' })).status, 'queued');
  const step = await (await r.runnerCall(r, h.runner))('task_step', { add: '다크 모드', state: 'doing' });
  assert.deepEqual(step.userWords, ['H에는 다크 모드도 넣어', 'H를 만들어 줘']);
});

test('a job queued in one turn starts later with that turn\'s words, not the ones typed since', async t => {
  const { r, user, chatOf } = await rig(t);
  user('J는 한 시간 뒤에 시작하고 끝나면 병합해');
  const { job } = await r.call('queue_add', { action: 'runner_start', args: { project: r.allowed, task: 'J 작업', new_task: { title: 'J', steps: [] } }, note: 'J', in_minutes: 60 });
  user('K는 무시해');
  await r.queue.runByUser(r.entry.id, job);
  const runner = (await r.store.ledger(r.entry.id)).runners.at(-1);
  assert.deepEqual(quoted(await chatOf(runner.id)), ['J는 한 시간 뒤에 시작하고 끝나면 병합해']);
});

test('what the agent bus quotes to a runner is its task\'s words, plus the running turn\'s', async t => {
  const { r, user, notice, start } = await rig(t);
  user('L을 만들어 줘');
  const l = await start('L');
  user('M을 만들어 줘');
  await start('M');
  const now = async () => (await r.runners.quotesFor(r.entry.id, l.runner)).map(item => item.text);
  assert.deepEqual(await now(), ['M을 만들어 줘', 'L을 만들어 줘'], 'a message sent in this turn passes the turn\'s words on');
  notice();
  assert.deepEqual(await now(), ['L을 만들어 줘']);
});

test('the turns of a chat: what was typed in each, and whether the agent asked back', () => {
  const at = n => ({ at: n });
  const turns = userTurnsOf([
    { kind: 'user', text: '첫 말', ...at(1) },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'tool_use', name: 'mcp__orchestrator__ask_user' }], ...at(2) },
    { kind: 'user', text: '[ADE orchestration] notice', by: 'ade', ...at(3) },
    { kind: 'steer', phase: 'queued', text: '끼워 넣은 말', ...at(4) },
    { kind: 'steer', phase: 'applied', text: '끼워 넣은 말', ...at(5) },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '어느 쪽일까요?' }], ...at(6) }
  ]);
  assert.deepEqual(turns.map(turn => [turn.said.map(item => item.text), turn.asked]), [[['끼워 넣은 말'], true], [['첫 말'], true]]);
});
