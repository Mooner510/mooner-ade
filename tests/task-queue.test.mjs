// 시작 전 대기열 (docs/CHAT_MODE_FEATURES.md §3): tasks sent with 새 작업 보내기 wait while the chats working across ADE are at the cap, start
// oldest first when a slot frees, survive a restart, and can be started now, edited or cancelled. The host (index.js) is faked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TASK_MISSING, TASK_RESTARTED, createTaskQueue, taskCap } from '../apps/local-server/src/task-queue.js';

async function rig(t, { cap = 2, working = 0 } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-task-queue-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'task-queue.json');
  const state = { cap, working, started: [], missing: new Set(), fail: null, gate: null };
  const host = {
    cap: () => state.cap, working: async () => state.working, exists: async root => !state.missing.has(root),
    async start(task) {
      if (state.gate) await state.gate;
      if (state.fail) throw Object.assign(new Error(state.fail), { code: 'CHAT_LIMIT' });
      state.started.push(task.text); state.working++;
      return { root: task.root, projectId: 'P', chatId: `chat-${task.text}`, agent: task.agent, cwd: task.root };
    }
  };
  const news = [];
  let clock = 1_000, seq = 0;
  const make = () => createTaskQueue({ file, host, now: () => clock++, newId: () => `t${++seq}`, onChange: (tasks, extra) => news.push({ tasks, ...extra }) });
  return { state, make, news, file };
}
const task = (text, root = '/w/a') => ({ root, agent: 'claude', text });
const settled = queue => queue.list(); // every change runs in one line: a list taken now comes after whatever was asked before

test('the cap setting is 0 to 16, default 4', () => {
  assert.equal(taskCap(undefined), 4);
  assert.equal(taskCap(0), 0);
  assert.equal(taskCap(16), 16);
  assert.equal(taskCap(17), 4);
  assert.equal(taskCap(2.5), 4);
});

test('below the cap a task starts at once; at the cap it waits and starts when a slot frees, oldest first', async t => {
  const r = await rig(t, { cap: 2, working: 1 }), queue = r.make();
  queue.begin();
  const first = await queue.submit(task('하나'));
  assert.equal(first.state, 'started');
  assert.equal(first.chatId, 'chat-하나');
  assert.deepEqual(r.news.at(-1).started, { root: '/w/a', projectId: 'P', chatId: 'chat-하나', agent: 'claude', cwd: '/w/a', taskId: first.id }, 'the windows hear it became a chat');
  for (const text of ['둘', '셋', '넷']) assert.equal((await queue.submit(task(text))).state, 'waiting');
  assert.deepEqual((await queue.list()).map(item => [item.text, item.state]), [['둘', 'waiting'], ['셋', 'waiting'], ['넷', 'waiting']]);
  r.state.working = 1; queue.poke(); await settled(queue);
  assert.deepEqual(r.state.started, ['하나', '둘'], 'one slot, the oldest');
  r.state.working = 0; queue.poke(); await settled(queue);
  assert.deepEqual(r.state.started, ['하나', '둘', '셋', '넷']);
  assert.deepEqual(await queue.list(), []);
});

test('a new task waits behind older ones even when a slot is free, and 0 means no cap', async t => {
  const r = await rig(t, { cap: 1, working: 1 }), queue = r.make();
  queue.begin();
  assert.equal((await queue.submit(task('먼저'))).state, 'waiting');
  r.state.working = 0;
  const later = await queue.submit(task('나중'));
  assert.equal(later.state, 'waiting', 'the older one goes first');
  await settled(queue);
  assert.deepEqual(r.state.started, ['먼저'], 'the poke the submit gave started the older one');
  r.state.cap = 0; queue.poke(); await settled(queue);
  assert.deepEqual(r.state.started, ['먼저', '나중']);
});

test('the list survives a restart, nothing starts before begin, and a task caught starting is failed, not sent twice', async t => {
  const r = await rig(t, { cap: 1, working: 1 }), one = r.make();
  one.begin();
  await one.submit(task('대기'));
  await one.submit(task('두번째'));
  // The app stopped while a task was being started: its record still says so.
  const saved = JSON.parse(await fs.readFile(r.file, 'utf8'));
  saved.tasks[1].state = 'starting';
  await fs.writeFile(r.file, JSON.stringify(saved));
  r.state.working = 0;
  const two = r.make();
  await two.loaded;
  assert.deepEqual((await two.list()).map(item => [item.text, item.state, item.reason]), [['대기', 'waiting', undefined], ['두번째', 'failed', TASK_RESTARTED]]);
  two.poke(); await settled(two);
  assert.deepEqual(r.state.started, [], 'nothing starts until the server is up and counts are known');
  two.begin(); await settled(two);
  assert.deepEqual(r.state.started, ['대기']);
  assert.deepEqual((await two.list()).map(item => item.text), ['두번째'], 'the failed one stays with its text');
});

test('지금 시작 passes the cap once; a cancelled task is gone; the text can change before it starts', async t => {
  const r = await rig(t, { cap: 1, working: 5 }), queue = r.make();
  queue.begin();
  const a = await queue.submit(task('a')), b = await queue.submit(task('b')), c = await queue.submit(task('c'));
  const edited = await queue.edit(b.id, 'b 고침');
  assert.equal(edited.text, 'b 고침');
  await assert.rejects(queue.edit(b.id, '  '), { code: 'INVALID_INPUT' });
  assert.equal((await queue.startNow(c.id)).state, 'started');
  assert.deepEqual(await queue.cancel(a.id), {});
  await assert.rejects(queue.cancel(a.id), { code: 'NOT_FOUND' });
  assert.deepEqual(r.state.started, ['c']);
  assert.deepEqual((await queue.list()).map(item => [item.text, item.state]), [['b 고침', 'waiting']]);
  const stored = JSON.parse(await fs.readFile(r.file, 'utf8'));
  assert.deepEqual(stored.tasks.map(item => item.text), ['b 고침'], 'written to disk');
});

test('a task whose project folder is gone is marked failed with the reason, and the next one still starts', async t => {
  const r = await rig(t, { cap: 1, working: 1 }), queue = r.make();
  queue.begin();
  await queue.submit(task('사라진', '/w/gone'));
  await queue.submit(task('남은'));
  r.state.missing.add('/w/gone'); r.state.working = 0; queue.poke(); await settled(queue);
  assert.deepEqual(r.state.started, ['남은']);
  assert.deepEqual((await queue.list()).map(item => [item.text, item.state, item.reason]), [['사라진', 'failed', TASK_MISSING]]);
});

test('a start that fails keeps the task and its text as failed; 지금 시작 tries again', async t => {
  const r = await rig(t, { cap: 4 }), queue = r.make();
  queue.begin();
  r.state.fail = '프로젝트당 최대 16개 채팅을 지원합니다.';
  const sent = await queue.submit(task('열여섯 번째'));
  assert.deepEqual([sent.state, sent.reason], ['failed', '프로젝트당 최대 16개 채팅을 지원합니다.']);
  assert.equal((await queue.list())[0].text, '열여섯 번째');
  r.state.fail = null;
  assert.equal((await queue.startNow(sent.id)).state, 'started');
  assert.deepEqual(await queue.list(), []);
});

test('slot-free events arriving together and a 지금 시작 at the same moment start each task once', async t => {
  const r = await rig(t, { cap: 3, working: 3 }), queue = r.make();
  queue.begin();
  const ids = [];
  for (const text of ['1', '2', '3']) ids.push((await queue.submit(task(text))).id);
  let open;
  r.state.gate = new Promise(resolve => { open = resolve; });
  r.state.working = 0;
  for (let i = 0; i < 10; i++) queue.poke();
  const now = queue.startNow(ids[0]).catch(error => error);
  queue.poke();
  open();
  const result = await now;
  await settled(queue);
  assert.deepEqual([...r.state.started].sort(), ['1', '2', '3'], 'every task once');
  assert.equal(r.state.started.length, 3);
  assert.ok(result.code === 'NOT_FOUND' || result.state === 'started', 'the start-now either started it or found it already started');
});
