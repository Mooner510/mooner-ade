// The desk (docs/DESK.md): one place the user speaks to. The chats, the sorting call and the bundle are faked here; the git side is in desk-bundle.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createDesk, misroutedText } from '../apps/local-server/src/desk/desk.js';
import { createRouter, parseRoute, routerInput, shortIds } from '../apps/local-server/src/desk/router.js';
import { asksBack, digestChat, outcomeOf } from '../apps/local-server/src/desk/digest.js';
import { named } from '../apps/local-server/src/desk/host.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
async function rig(t, { places = 9 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-desk-'));
  const chats = new Map(), answers = [], started = [], landed = [];
  let seq = 0, clock = 1000;
  const fake = (chatId, title, project = 'web') => {
    const chat = { chatId, title, project, status: 'idle', sent: [], interrupts: 0, working: () => chat.status === 'working', state: () => ({ status: chat.status }),
      async send(text, images, options) { if (chat.fail) throw new Error(chat.fail); chat.sent.push({ text, images, ...options }); chat.status = 'working'; }, async interrupt() { chat.interrupts++; chat.status = 'idle'; } };
    chats.set(chatId, chat); return chat;
  };
  const projects = [{ root: '/w/web', name: 'web' }, { root: '/w/api', name: 'api' }];
  const host = {
    chats: () => [...chats.values()].map(chat => ({ projectId: chat.project, root: `/w/${chat.project}`, project: chat.project, chatId: chat.chatId, agent: 'claude', title: chat.title, working: chat.working(), asking: false, minutes: 1, first: chat.title, last: [chat.title], reply: '' })),
    projects: () => projects, chat: (projectId, chatId) => chats.get(chatId) ?? null, reopen: async to => { if (host.gone) throw new Error('없음'); return fake(to.chatId, to.title); }, outcome: chat => 'outcome' in chat ? chat.outcome : { status: 'success', text: '다 했습니다' }, full: async () => [...chats.values()].filter(chat => chat.working()).length >= places,
    async start(input) { const chat = fake(`new-${++seq}`, input.text, path.basename(input.root)); chat.status = 'working'; started.push(input); return { projectId: chat.project, root: input.root, chatId: chat.chatId, agent: 'claude' }; },
    async landed(item) { landed.push(item.id); return host.note?.(item) ?? null; }, changed() {}
  };
  const router = { asked: [], async route(context) { router.asked.push(context); const next = answers.shift(); if (next instanceof Error) throw next; return { items: (Array.isArray(next) ? next : [next]).map(item => ({ alt: '', project: 'web', kind: 'fix', ...item })) }; }, warm() {}, stop() {} };
  const make = () => createDesk({ file: path.join(dir, 'desk.json'), imageDir: path.join(dir, 'images'), host, router, now: () => clock++, settle: async () => {} });
  const desk = make(); await desk.begin();
  // Everything the desk has begun is over: its line of work is empty, also after what that work started.
  const calm = async () => { for (let i = 0; i < 4; i++) { await turn(); await desk.seen([]); } };
  t.after(async () => { await desk.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  const say = async (text, answer, more = {}) => { if (answer) answers.push(answer); const item = await desk.send({ text, ...more }); await calm(); return item.id; };
  const end = async (chat, text = '끝', status = 'success') => { chat.status = 'idle'; desk.onChatEvent(chat.project, chat.chatId, { kind: 'result', status, text, at: clock++ }); await calm(); };
  const get = async id => (await desk.list()).find(item => item.id === id);
  return { dir, desk, calm, make, fake, chats, answers, started, landed, router, host, say, end, get };
}

test('a correction goes into the running turn at once, another job waits until the turn is over, one job at a time', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바');
  const first = await r.say('사이드바 폭을 줄여줘', { to: 'aaaa1111', kind: 'add' });
  assert.equal((await r.get(first)).state, 'working');
  const fix = await r.say('아니 200이 아니라 240', { to: 'aaaa1111', kind: 'fix' });
  assert.equal(chat.sent.at(-1).steer, true);
  const jobs = [await r.say('아이콘도 바꿔줘', { to: 'aaaa1111', kind: 'add' }), await r.say('색도 바꿔줘', { to: 'aaaa1111', kind: 'add' })];
  assert.deepEqual([(await r.get(jobs[0])).state, (await r.get(jobs[1])).state], ['waiting', 'waiting']);
  assert.equal(chat.sent.length, 2);
  r.desk.onChatEvent('web', 'aaaa1111', { kind: 'steer', phase: 'applied', text: '아니 200이 아니라 240', at: 1 });
  await r.end(chat, '폭을 240으로 바꿨습니다.');
  assert.equal((await r.get(fix)).result, '폭을 240으로 바꿨습니다.');
  assert.equal((await r.get(first)).with, fix); // one answer for both: shown once
  assert.equal(chat.sent.at(-1).text, '아이콘도 바꿔줘');
  assert.equal((await r.get(jobs[1])).state, 'waiting');
  await r.end(chat);
  assert.equal(chat.sent.at(-1).text, '색도 바꿔줘');
});

test('a steered message the turn did not take in is not over when that turn ends', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바');
  await r.say('줄여줘', { to: 'aaaa1111' });
  const late = await r.say('240으로', { to: 'aaaa1111' });
  r.desk.onChatEvent('web', 'aaaa1111', { kind: 'result', status: 'success', text: '줄였습니다', at: 9e9 }); await r.calm(); // the CLI goes on with the late line: still working
  assert.equal((await r.get(late)).state, 'working');
  await r.end(chat, '240으로 했습니다');
  assert.equal((await r.get(late)).state, 'done');
});

test('a new subject becomes a new chat; past the limit of working chats it waits, and "now" starts it anyway', async t => {
  const r = await rig(t, { places: 1 });
  const one = await r.say('결제 화면 만들어줘', { to: 'new', kind: 'add' }), two = await r.say('로그인 고쳐줘', { to: 'new', project: 'api', kind: 'add' });
  assert.equal((await r.get(one)).to.chatId, 'new-1');
  assert.deepEqual([(await r.get(two)).state, (await r.get(two)).to], ['waiting', { root: '/w/api', fresh: true }]);
  await r.desk.now(two); await r.calm();
  assert.equal(r.started.length, 2);
  assert.equal((await r.get(two)).state, 'working');
});

test('when it cannot tell, the user is not asked: words about something go to the likeliest chat, a job of its own gets a new one', async t => {
  const r = await rig(t), side = r.fake('aaaa1111', '사이드바'), pay = r.fake('bbbb2222', '결제', 'api');
  const named = await r.say('제목은 영어로', { to: 'ask', alt: 'bbbb2222', kind: 'fix' });
  assert.deepEqual([(await r.get(named)).state, (await r.get(named)).guess, pay.sent[0].text], ['working', true, '제목은 영어로']);
  await r.say('이것도', { to: 'ask', kind: 'fix' }); // nothing named: the chat just spoken to, not the first of the list
  assert.deepEqual([pay.sent.at(-1).text, side.sent.length], ['이것도', 0]);
  const job = await r.say('로그 정리해줘', { to: 'ask', alt: 'aaaa1111', kind: 'add', project: 'api' });
  assert.deepEqual([(await r.get(job)).guess, r.started[0].root, side.sent.length], [true, '/w/api', 0]);
  const moved = await r.desk.move(job, { chatId: 'aaaa1111' });
  assert.deepEqual([moved.guess, side.sent[0].text], [undefined, '로그 정리해줘']);
});

test('what a wrong guess could not take back is asked, with the likeliest chats; with one chat there is nothing to ask', async t => {
  const r = await rig(t), one = r.fake('aaaa1111', '사이드바');
  assert.equal((await r.get(await r.say('머지해줘', { to: 'ask', kind: 'ship' }))).to.chatId, 'aaaa1111');
  await r.end(one); r.fake('bbbb2222', '결제');
  const ship = await r.say('배포해줘', { to: 'ask', alt: 'bbbb2222', kind: 'ship' }), stop = await r.say('그만', { to: 'ask', kind: 'stop' });
  assert.deepEqual([(await r.get(ship)).state, (await r.get(ship)).picks], ['choose', ['bbbb2222', 'aaaa1111']]);
  assert.deepEqual([(await r.get(stop)).state, one.interrupts], ['choose', 0]);
});

test('Claude could not sort: Codex is asked on the second try only', async () => {
  const asked = [], router = createRouter({ spawn: () => { throw new Error('한도'); }, backup: async input => { asked.push(input); return '{"items":[{"to":"new","project":"web","kind":"add"}]}'; } });
  const context = { chats: [], projects: ['web'], text: '새 화면' };
  await assert.rejects(router.route(context), /한도/); assert.equal(asked.length, 0);
  assert.equal((await router.route(context, true)).items[0].to, 'new'); assert.match(asked[0], /새 화면/);
  router.stop();
});

test('a request says why its chat runs on another Provider, and what it was answered with', async t => {
  const r = await rig(t), start = r.host.start;
  r.host.start = async input => ({ ...await start(input), agent: 'codex', why: 'Claude 5시간 한도를 90% 써서 Codex에 맡겼습니다.' });
  const id = await r.say('결제 화면', { to: 'new', kind: 'add' }), chat = r.chats.get('new-1'); chat.state = () => ({ status: chat.status, model: 'gpt-6-sol', effort: 'medium' });
  assert.deepEqual([(await r.get(id)).to.agent, (await r.get(id)).to.why], ['codex', undefined]); assert.match((await r.get(id)).why, /90%/);
  await r.end(chat); assert.deepEqual((await r.get(id)).ran, { model: 'gpt-6-sol', effort: 'medium' });
});

test('the sorting call is tried once more before the user picks; nothing is lost', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바'), down = () => new Error('로그인이 필요합니다.');
  r.answers.push(down()); const again = await r.say('줄여줘', { to: 'aaaa1111' });
  assert.equal((await r.get(again)).state, 'working');
  await r.end(chat); r.answers.push(down()); const broken = await r.say('저것도', down());
  assert.deepEqual([(await r.get(broken)).state, (await r.get(broken)).reason, (await r.get(broken)).picks], ['choose', '로그인이 필요합니다.', ['aaaa1111']]);
  await r.desk.move(broken, { chatId: 'aaaa1111' });
  assert.equal(chat.sent.at(-1).text, '저것도');
});

test('an answer to a chat skips the sorting; pictures reach the chat and are deleted after', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바');
  await r.say('이렇게', null, { to: { chatId: 'aaaa1111' }, images: [{ mime: 'image/png', data: 'AAAA' }] });
  assert.equal(r.router.asked.length, 0);
  assert.deepEqual(chat.sent[0].images, [{ mime: 'image/png', data: 'AAAA' }]);
  await r.end(chat);
  assert.deepEqual(await fs.readdir(path.join(r.dir, 'images')), []);
});

test('sent to the wrong chat: that chat is told to leave it and the right one gets the words', async t => {
  const r = await rig(t), wrong = r.fake('aaaa1111', '사이드바'), right = r.fake('bbbb2222', '결제', 'api');
  const id = await r.say('환불 버튼 추가', { to: 'aaaa1111' });
  await r.desk.move(id, { chatId: 'bbbb2222' });
  assert.deepEqual([wrong.sent.at(-1).text, wrong.sent.at(-1).by], [misroutedText('환불 버튼 추가'), 'ade']);
  assert.equal(right.sent[0].text, '환불 버튼 추가');
  await r.end(wrong); // the wrong chat ending says nothing about the request
  assert.equal((await r.get(id)).state, 'working');
});

test('"stop" ends the turn and then says why; a cancelled one that waits is dropped', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바');
  const first = await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }), next = await r.say('색도', { to: 'aaaa1111', kind: 'add' }), held = await r.say('글꼴도', { to: 'aaaa1111', kind: 'add' });
  await r.desk.cancel(next);
  await r.say('그거 하지 마', { to: 'aaaa1111', kind: 'stop' });
  assert.equal(chat.interrupts, 1);
  assert.deepEqual([(await r.get(first)).state, (await r.get(next)).state], ['stopped', 'stopped']);
  // What stood in line behind the stopped work goes only when the user says so; words said after it are not held up by it.
  await r.end(chat, '멈췄습니다');
  assert.deepEqual([(await r.get(held)).state, (await r.get(held)).hold, r.desk.open()], ['waiting', true, 1]);
  await r.say('다른 일', { to: 'aaaa1111', kind: 'add' }); assert.equal(chat.sent.at(-1).text, '다른 일'); await r.end(chat);
  assert.equal((await r.get(held)).state, 'waiting');
  await r.desk.now(held); assert.equal(chat.sent.at(-1).text, '글꼴도');
  assert.deepEqual([chat.sent[1].text, chat.sent[1].steer], ['그거 하지 마', false]);
});

test('a chat that asked the user something keeps its next job waiting until the answer', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바');
  await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }); const next = await r.say('색도 바꿔줘', { to: 'aaaa1111', kind: 'add' });
  await r.end(chat, '골라 주세요\n```ui\n["form","폭","",["radio","w","폭","240","280"]]\n```');
  assert.equal((await r.get(next)).state, 'waiting');
  await r.say('240', null, { to: { chatId: 'aaaa1111' } });
  await r.end(chat, '240으로 했습니다');
  assert.equal(chat.sent.at(-1).text, '색도 바꿔줘');
});

test('one message with two jobs becomes two requests, only when the parts are the user\'s own words', () => {
  const chats = [{ chatId: 'aaaa1111', project: 'web' }, { chatId: 'bbbb2222', project: 'api' }], projects = ['web', 'api'], text = '사이드바 폭 줄이고 환불 버튼도 추가해줘';
  const answer = parts => JSON.stringify({ items: parts.map(([to, words]) => ({ to, alt: '', project: 'web', kind: 'add', text: words })) });
  assert.deepEqual(parseRoute(answer([['aaaa', '사이드바 폭 줄이고'], ['bbbb', '환불 버튼도 추가해줘']]), { chats, projects, text }).map(item => [item.to, item.project]), [['aaaa1111', 'web'], ['bbbb2222', 'api']]);
  assert.equal(parseRoute(answer([['aaaa', '사이드바 폭 줄이고'], ['bbbb', '결제 버튼']]), { chats, projects, text }).length, 1); // reworded
  assert.equal(parseRoute(answer([['aaaa', '사이드바'], ['bbbb', '환불']]), { chats, projects, text }).length, 1); // most of it left out
  assert.equal(parseRoute('{"items":[{"to":"zzzz","project":"web","kind":"fix"}]}', { chats, projects, text })[0].to, 'ask'); // an id it made up
  assert.equal(parseRoute('{"items":[{"to":"new","project":"없는 것","kind":"add"}]}', { chats, projects, text })[0].to, 'ask');
  assert.throws(() => parseRoute('모르겠습니다', { chats, projects, text }));
});

test('going back on finished work reaches the chat that did it, also after its tab was closed', async t => {
  const r = await rig(t), id = await r.say('결제 화면 만들어줘', { to: 'new', kind: 'add' }), chatId = (await r.get(id)).to.chatId;
  await r.end(r.chats.get(chatId)); r.chats.delete(chatId);
  await r.say('결제 화면 원래대로 돌려줘', { to: chatId });
  assert.ok(r.router.asked.at(-1).chats.some(chat => chat.chatId === chatId));
  assert.equal(r.chats.get(chatId).sent[0].text, '결제 화면 원래대로 돌려줘');
});

test('the list survives a restart; one that was being sorted is sorted again, one that was being sent is asked about', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바');
  await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }); const next = await r.say('색도', { to: 'aaaa1111', kind: 'add' });
  await r.desk.stop();
  const file = path.join(r.dir, 'desk.json'), data = JSON.parse(await fs.readFile(file, 'utf8')); data.requests.push({ id: 'x', at: 5, text: '배정 중', state: 'routing' }, { id: 'y', at: 6, text: '보내는 중', state: 'routing', to: { projectId: 'web', root: '/w/web', chatId: 'aaaa1111' } }); r.answers.push({ to: 'new', kind: 'add' }); await fs.writeFile(file, JSON.stringify(data));
  const again = r.make(); await again.begin(); for (let i = 0; i < 4; i++) { await turn(); await again.seen([]); }
  assert.deepEqual((await again.list()).map(item => item.state), ['working', 'waiting', 'working', 'choose']);
  assert.equal(chat.sent.length, 1); assert.ok(next);
  await again.stop();
});

test('a turn that ended while the app was closed is found again; a chat that is gone is said', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바'), other = r.fake('bbbb2222', '결제');
  const one = await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }); await r.desk.stop();
  chat.status = 'idle';
  const again = r.make(); await again.begin();
  assert.deepEqual((await again.list()).map(item => [item.state, item.result]), [['done', '다 했습니다']]);
  await again.send({ text: '환불', to: { chatId: 'bbbb2222' } }); await turn(); await again.stop();
  other.status = 'idle'; other.outcome = null; const cut = r.make(); await cut.begin();
  assert.deepEqual([(await cut.list()).at(-1).state, (await cut.list()).at(-1).result], ['stopped', undefined]); // cut off: an older answer is not taken for its own
  await cut.send({ text: '환불 다시', to: { chatId: 'bbbb2222' } }); await turn(); await cut.stop();
  r.chats.delete('bbbb2222'); r.host.gone = true;
  const third = r.make(); await third.begin();
  assert.equal((await third.list()).at(-1).state, 'stopped'); assert.ok(one && other);
  await third.stop();
});

test('a merge that takes long holds back only the next job of that chat', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바'), other = r.fake('bbbb2222', '결제'); let merged;
  r.host.note = () => new Promise(resolve => { merged = resolve; });
  await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }); const next = await r.say('색도', { to: 'aaaa1111', kind: 'add' });
  await r.end(chat);
  assert.equal((await r.get(next)).state, 'waiting');
  await r.say('환불', { to: 'bbbb2222', kind: 'add' }); assert.equal(other.sent.length, 1);
  merged({ state: 'merged' }); await r.calm();
  assert.equal(chat.sent.at(-1).text, '색도');
});

test('a correction said while the new chat is still starting waits for it instead of failing', async t => {
  const r = await rig(t), id = await r.say('README를 만들어줘', { to: 'new', kind: 'add' }), chat = r.chats.get((await r.get(id)).to.chatId), send = chat.send;
  let tries = 0;
  chat.send = async (...input) => { if (++tries < 3) throw Object.assign(new Error('이전 응답이 끝난 뒤 보내세요.'), { code: 'CHAT_BUSY' }); return send(...input); };
  const fix = await r.desk.send({ text: '영어로 써줘', to: { chatId: chat.chatId } });
  for (let i = 0; i < 20 && (await r.get(fix.id)).state !== 'working'; i++) { assert.notEqual((await r.get(fix.id)).state, 'failed'); await r.calm(); }
  const now = await r.get(fix.id);
  assert.deepEqual([now.state, now.how, now.soon, tries], ['working', 'steer', undefined, 3]);
  assert.equal(chat.sent.at(-1).text, '영어로 써줘');
});

test('words said right after a request are sorted once its chat is known', async t => {
  const r = await rig(t); let open; const wait = new Promise(resolve => { open = resolve; }), route = r.router.route;
  r.router.route = async context => { if (!r.router.asked.length) { r.router.asked.push(context); await wait; return { items: [{ to: 'new', alt: '', project: 'web', kind: 'add' }] }; } return route(context); };
  r.answers.push({ to: 'new-1' });
  const first = await r.desk.send({ text: '변경 기록을 만들어줘' }), second = await r.desk.send({ text: '제목은 영어로' });
  await r.calm(); assert.equal(r.router.asked.length, 1); open(); await r.calm(); await r.calm();
  assert.ok(r.router.asked[1].chats.some(chat => chat.chatId === 'new-1') && r.router.asked[1].said.some(item => item.text === '변경 기록을 만들어줘'));
  assert.deepEqual([(await r.get(first.id)).to.chatId, (await r.get(second.id)).to.chatId, (await r.get(second.id)).how], ['new-1', 'new-1', 'steer']);
});

test('a new chat whose first message is refused gives the request back', async t => {
  const r = await rig(t), start = r.host.start;
  r.host.start = async input => ({ ...await start(input), sending: Promise.reject(new Error('로그인이 필요합니다.')) });
  const id = await r.say('결제 화면', { to: 'new', kind: 'add' }), item = await r.get(id);
  assert.deepEqual([item.state, item.reason, item.to], ['failed', '로그인이 필요합니다.', { root: '/w/web', fresh: true }]);
  assert.equal(r.desk.open(), 1);
});

test('a chat asked to commit is looked at again when it ends', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바'); let state = 'dirty';
  r.host.note = () => ({ state });
  const id = await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }); await r.end(chat);
  assert.equal((await r.get(id)).note.state, 'dirty');
  state = 'merged'; await r.end(chat, '커밋했습니다');
  assert.equal((await r.get(id)).note.state, 'merged');
});

test('the pull request of a bundle is on the list too, and what did not merge can be tried again', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바'); let state = 'failed'; r.host.note = () => ({ state });
  const pr = await r.desk.track({ text: 'PR을 만들어 줘', root: '/w/web', start: () => r.host.start({ root: '/w/web', text: 'PR을 만들어 줘' }) }); await r.calm();
  assert.deepEqual([(await r.get(pr.id)).state, (await r.get(pr.id)).pr], ['working', true]);
  await r.end(r.chats.get(pr.to.chatId), 'PR #1을 열었습니다'); assert.deepEqual([(await r.get(pr.id)).result, r.landed], ['PR #1을 열었습니다', []]);
  const id = await r.say('줄여줘', { to: 'aaaa1111', kind: 'add' }); await r.end(chat); assert.equal((await r.get(id)).note.state, 'failed');
  state = 'merged'; await r.desk.land(id); await r.calm(); assert.equal((await r.get(id)).note.state, 'merged');
  await assert.rejects(r.desk.land(id));
});

test('what the model reads: chats by short id, what was said before, the new words', () => {
  const chats = [{ chatId: 'aaaa1111', project: 'web', title: '사이드바', working: true, minutes: 3, first: '사이드바 만들기', last: ['폭 줄이기'], reply: '줄였습니다' }, { chatId: 'aaaa2222', project: 'api', title: '결제', minutes: 9, first: '결제', last: ['결제'] }];
  assert.deepEqual([...shortIds(chats).values()], ['aaaa11', 'aaaa22']);
  const input = routerInput({ chats, projects: ['web', 'api'], said: [{ chatId: 'aaaa1111', text: '폭 줄이기' }, { chatId: 'gone', text: '없는 채팅' }], text: '더 줄여줘', images: 2 });
  assert.match(input, /- aaaa11 \| web \| 일하는 중, 3분 전에 말함 \| 사이드바/); assert.match(input, /- aaaa11: 폭 줄이기/); assert.doesNotMatch(input, /없는 채팅/); assert.match(input, /그림 2장 첨부/);
});

test('the sorting process is kept for the next message, replaced when it is used up, and a dead one fails its message only', async () => {
  const spawned = [];
  const spawn = () => { const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); spawned.push(child);
    child.stdin.on('data', () => { if (child.dead) return child.emit('close', 1); child.stdout.write(`${JSON.stringify({ type: 'result', result: '{"items":[{"to":"new","project":"web","kind":"add"}]}', total_cost_usd: 0.01 })}\n`); }); return { child, kill() {} }; };
  const router = createRouter({ spawn, limits: { perProcess: 2, idleMs: 50_000, timeoutMs: 1000 } }), context = { chats: [], projects: ['web'], text: '새 일' };
  assert.equal((await router.route(context)).items[0].to, 'new'); await router.route(context); assert.equal(spawned.length, 1);
  await router.route(context); assert.equal(spawned.length, 2);
  spawned[1].dead = true; await assert.rejects(router.route(context), /끝났습니다/); await router.route(context); assert.equal(spawned.length, 3);
  router.stop();
});

test('a chat in a few lines: first and latest requests, the ends of its last answer, whether it asked back', () => {
  const said = (text, at, more) => ({ kind: 'user', text, at, ...more }), answer = text => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] });
  const digest = digestChat([said('하나', 1), answer('네'), said('둘', 2), said('[ADE agent bus] x', 3), said('자동', 4, { by: 'ade' }), said('셋', 5), said('넷', 6), answer(`시작${'가'.repeat(600)}끝`)]);
  assert.deepEqual([digest.first, digest.last, digest.at], ['하나', ['둘', '셋', '넷'], 6]);
  assert.ok(digest.reply.startsWith('시작') && digest.reply.endsWith('끝') && digest.reply.length < 340);
  assert.equal(asksBack('더 줄일까요?'), false);
  const turnsOf = [said('하나', 1), answer('하나 끝'), { kind: 'result', status: 'success', text: '', at: 3 }, said('둘', 5), answer('둘 하는 중')];
  assert.deepEqual([outcomeOf(turnsOf, 1), outcomeOf(turnsOf, 5)], [{ status: 'success', text: '하나 끝' }, null]);
  assert.deepEqual(named([{ root: '/a/web' }, { root: '/b/web' }, { root: '/a/api' }]).map(item => item.name), ['a/web', 'b/web', 'api']);
});

test('a long answer: the list carries its beginning, the whole is asked for; the files it names are kept with it', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '보고서'), text = `${'가'.repeat(9000)}\nADE_ARTIFACT: /w/web/report.html`;
  const id = await r.say('보고서 써줘', { to: 'aaaa1111' });
  r.desk.onChatEvent('web', 'aaaa1111', { kind: 'message', role: 'assistant', id: 'm1', blocks: [{ type: 'text', text }] });
  await r.end(chat, text);
  const item = await r.get(id);
  assert.deepEqual([item.result.length, item.cut, item.files], [8000, true, ['m1']]);
  assert.equal((await r.desk.answer(id)).text, text);
});

test('words said in the chat itself: on the list and into the bundle for a chat the desk opened, not for the user\'s own', async t => {
  const r = await rig(t), own = r.fake('aaaa1111', '내 채팅');
  await r.say('결제 화면 만들어줘', { to: 'new', kind: 'add' });
  const chat = r.chats.get('new-1');
  r.desk.onChatEvent('web', 'new-1', { kind: 'user', text: '결제 화면 만들어줘', at: 1002 }); await r.calm(); // the desk's own message
  await r.end(chat, '만들었습니다'); const before = r.landed.length;
  chat.status = 'working'; r.desk.onChatEvent('web', 'new-1', { kind: 'user', text: '버튼은 파랗게', at: 200_000 }); await r.calm();
  chat.status = 'idle'; r.desk.onChatEvent('web', 'new-1', { kind: 'result', status: 'success', text: '파랗게 했습니다', at: 200_001 }); await r.calm();
  const list = await r.desk.list();
  assert.deepEqual(list.map(item => [item.text, item.state, item.result, item.seen === true]), [['결제 화면 만들어줘', 'done', '만들었습니다', false], ['버튼은 파랗게', 'done', '파랗게 했습니다', true]]);
  assert.equal(r.landed.length, before + 1);
  own.status = 'working'; r.desk.onChatEvent('web', 'aaaa1111', { kind: 'user', text: '이건 내 채팅', at: 200_002 });
  r.desk.onChatEvent('web', 'new-1', { kind: 'user', text: '/compact', at: 200_003 }); await r.calm();
  assert.equal((await r.desk.list()).length, 2);
});

test('stopped at the plan\'s limit: said why, and done when the chat goes on by itself', async t => {
  const r = await rig(t), chat = r.fake('aaaa1111', '사이드바'); chat.agent = 'claude';
  const id = await r.say('줄여줘', { to: 'aaaa1111' });
  chat.state = () => ({ status: chat.status, limitWait: { on: true, resetsAt: 5e12 } });
  await r.end(chat, '', 'failed');
  let item = await r.get(id);
  assert.deepEqual([item.state, item.reason, item.limit], ['failed', 'Claude 사용 한도에 닿아 멈췄습니다.', { on: true, at: 5e12 }]);
  await r.end(chat, '줄였습니다');
  item = await r.get(id);
  assert.deepEqual([item.state, item.result, item.reason, item.limit], ['done', '줄였습니다', undefined, undefined]);
  // 여러 계정 돌려쓰기: the same with the next account instead of the reset.
  const moved = await r.say('또 줄여줘', { to: 'aaaa1111' }); chat.state = () => ({ status: chat.status, limitWait: { on: false, moving: true, resetsAt: 5e12 } });
  await r.end(chat, '', 'failed'); item = await r.get(moved);
  assert.deepEqual([item.state, item.reason, item.limit], ['failed', 'Claude 사용 한도에 닿아 다른 계정으로 이어서 합니다.', { on: false, at: null }]);
  await r.end(chat, '더 줄였습니다'); item = await r.get(moved); assert.deepEqual([item.state, item.result, item.limit], ['done', '더 줄였습니다', undefined]);
});
