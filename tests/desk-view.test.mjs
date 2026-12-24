// How the desk reads (apps/web/src/desk/thread.ts): the order of the conversation, what is said of a request, the board beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blocksOf, boardOf, hasPictures, isReport, noEmpty, placeOf, sameChat, statusOf, switchText, targetInput, targetOptions } from '../apps/web/src/desk/thread.ts';

const chat = (chatId, more) => ({ projectId: 'p', root: '/w/web', project: 'web', chatId, agent: 'claude', title: chatId, working: false, asking: false, minutes: 1, doing: '', ...more });
const state = (requests, chats = []) => ({ requests, chats, needs: [], projects: [{ root: '/w/web', name: 'web' }, { root: '/w/api', name: 'api' }], bundles: {} });

test('an answer stands under what it answers, corrections included, and the newest is at the end', () => {
  const blocks = blocksOf([{ id: 'a', at: 1, text: '하나', state: 'done', endedAt: 5, with: 'c' }, { id: 'c', at: 2, text: '정정', state: 'done', result: '끝', endedAt: 5 }, { id: 'b', at: 3, text: '둘', state: 'waiting' }]);
  assert.deepEqual(blocks.map(block => [block.key, block.requests.map(item => item.id), block.answer?.id]), [['b', ['b'], undefined], ['a', ['a', 'c'], 'c']]);
  // While it works the correction is already with its request, and the block keeps its key when the answer comes.
  const to = { chatId: 'x', root: '/w/web' }, working = blocksOf([{ id: 'a', at: 1, text: '하나', state: 'working', to }, { id: 'b', at: 2, text: '둘', state: 'working', to: { chatId: 'y', root: '/w/web' } }, { id: 'c', at: 3, text: '정정', state: 'working', to }]);
  assert.deepEqual(working.map(block => [block.key, block.requests.map(item => item.id)]), [['b', ['b']], ['a', ['a', 'c']]]);
  assert.deepEqual(blocksOf([{ id: 'pick', at: 1, text: '?', state: 'choose' }, { id: 'a', at: 2, text: '하나', state: 'done', result: '끝', endedAt: 9 }]).map(block => block.key), ['a', 'pick']);
  // The request it was answered with was cleared from the list: it still shows.
  assert.deepEqual(blocksOf([{ id: 'a', at: 1, text: '하나', state: 'done', endedAt: 5, with: 'gone' }]).map(block => block.key), ['a']);
});

test('one line says what became of a request', () => {
  assert.equal(statusOf({ state: 'routing' }).text, '맡길 채팅을 찾는 중');
  assert.equal(statusOf({ state: 'waiting', to: { root: '/w/web', fresh: true } }).text, '차례가 되면 시작');
  assert.deepEqual([statusOf({ state: 'working' }).text, statusOf({ state: 'working' }, true).text], ['일하는 중', '답을 기다림']);
  assert.deepEqual(statusOf({ state: 'done', note: { state: 'conflict' } }), { tone: 'warn', text: '다른 작업과 겹쳐 합치지 못함' });
  assert.equal(statusOf({ state: 'done', note: { state: 'merged' } }).text, '완료');
  assert.deepEqual(statusOf({ state: 'waiting', soon: true, to: { chatId: 'a', root: '/w/web' } }), { tone: 'work', text: '채팅이 준비되면 바로 전달' });
  assert.equal(statusOf({ state: 'failed', reason: '로그인이 필요합니다.' }).text, '로그인이 필요합니다.');
});

test('chats that ask come first, then the working ones, then the rest as they were', () => {
  const view = state([], [chat('rest'), chat('last'), chat('work', { working: true }), chat('ask', { asking: true })]);
  assert.deepEqual(boardOf(view).map(item => item.chatId), ['ask', 'work', 'rest', 'last']);
});

test('finished work reads as a report, an answer to a question does not', () => {
  assert.equal(isReport({ result: '색인이 없어 느립니다.' }), false);
  for (const answer of [{ result: '고쳤습니다.', note: { state: 'merged', changes: { count: 1 } } }, { result: '만들었습니다.', files: ['m1'] }, { result: '**끝**\n\n## 확인 결과\n- 봤습니다' }, { result: '```ade-compare\n{}\n```' }]) assert.equal(isReport(answer), true);
  assert.deepEqual(['```ade-media\n{}\n```', '![화면](/a.png)', '`ade-media` 블록', '```json\n{}\n```'].map(hasPictures), [true, true, false, false]);
  assert.equal(noEmpty('끝\n\n```ui\n```\n\n```ui\n[1]\n```\n```js\n\n```\n뒤'), '끝\n\n\n```ui\n[1]\n```\n뒤');
});

test('a chat is named only when the block above is another one', () => {
  const to = chatId => ({ chatId, root: '/w/web' }), blocks = blocksOf([{ id: 'a', at: 1, text: '하나', state: 'done', result: '끝', endedAt: 2, to: to('x') }, { id: 'b', at: 3, text: '둘', state: 'working', to: to('x') }, { id: 'c', at: 4, text: '셋', state: 'working', to: to('y') }, { id: 'd', at: 5, text: '넷', state: 'routing' }]);
  assert.deepEqual(blocks.map((block, index) => sameChat(blocks[index - 1], block)), [false, true, false, false]);
});

test('a request can go to any chat or to a new one in any project; the second guess is offered first', () => {
  const view = state([], [chat('one'), chat('two')]), options = targetOptions(view, 'two');
  assert.deepEqual(options.map(item => item.value), ['c:two', 'c:one', 'p:/w/web', 'p:/w/api']);
  assert.deepEqual(targetOptions(view, 'two', '/w/api').map(item => item.value).slice(2), ['p:/w/api', 'p:/w/web']);
  assert.deepEqual([targetInput('c:two'), targetInput('p:/w/api'), targetInput('auto')], [{ chatId: 'two' }, { root: '/w/api' }, undefined]);
  assert.deepEqual(placeOf(view, { root: '/w/api', fresh: true }), { project: 'api', title: '새 채팅' });
});

test('the switch from V1 says what comes over, what goes on by itself and what stays', () => {
  const item = (title, more) => ({ title, root: '/w/web', working: false, kind: 'task', ...more });
  const said = switchText({ items: [item('검색', { working: true }), item('예약', { kind: 'job', root: '' })], rules: 2, questions: 1 });
  assert.match(said, /작업 2개를 옮깁니다\.\n- 검색 \(web\): 하던 일을 계속합니다\n- 예약: 시작할지 직접 정합니다/);
  assert.match(said, /지속 규칙 2개/); assert.match(said, /질문 1개는 옮기지 않습니다/);
  const none = switchText({ items: [], rules: 0, questions: 0 });
  assert.match(none, /^옮길 작업은 없습니다\./); assert.doesNotMatch(none, /규칙|질문/);
  assert.match(switchText({ items: Array.from({ length: 8 }, (_, index) => item(`일 ${index}`)), rules: 0, questions: 0 }), /그 밖에 2개/);
});
