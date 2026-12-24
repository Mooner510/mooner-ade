// From Orchestrator V1 to V2 (docs/DESK.md "V1에서 전환"): V1's own modules with the rig's recording chats, the desk's real list; and the server's rule that only one is on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { orchRig } from './orchestration-helpers.mjs';
import { createDesk } from '../apps/local-server/src/desk/desk.js';
import { createFromV1, taskText } from '../apps/local-server/src/desk/from-v1.js';
import { rulesNote } from '../apps/local-server/src/desk/host.js';
import { createRules } from '../apps/local-server/src/orchestration/rules.js';

async function both(t) {
  const v1 = await orchRig(t), sent = [], opened = [];
  const chatOf = to => v1.projects.get(to.projectId)?.chats.get(to.chatId) ?? null;
  const work = chat => ({ working: () => chat.state().status === 'working', state: chat.state, async send(text) { sent.push({ chat: chat.id, text }); chat.work(); }, async interrupt() { chat.rest(); } });
  const desk = createDesk({ file: path.join(v1.data, 'desk.json'), imageDir: path.join(v1.data, 'images'), settle: async () => {}, router: { stop() {} },
    host: { chats: () => [], projects: () => [{ root: v1.allowed, name: 'allowed' }], chat: (projectId, chatId) => { const chat = chatOf({ projectId, chatId }); return chat && work(chat); }, full: async () => false, outcome: () => null, landed: async () => null, changed() {},
      async start({ root, text }) { sent.push({ root, text }); return { projectId: 'p-new', root, chatId: 'new-chat-1', agent: 'claude' }; } } });
  await desk.begin(); t.after(() => desk.stop());
  const rules = createRules({ file: path.join(v1.data, 'rules.json') });
  let stopped = 0, kept = '';
  const move = createFromV1({ store: v1.store, runners: v1.runners, queue: v1.queue, rules, host: {
    open: async to => { opened.push(to.chatId); const chat = chatOf(to); if (!chat) throw new Error('없음'); return chat; }, root: async folder => folder, working: chat => chat.state().status === 'working', stopOrchestrators: async () => { stopped++; } } });
  const take = () => move.take(desk, { known: kept, keepRules: async added => { kept = [kept, ...added].filter(Boolean).join('\n'); } });
  return { v1, desk, rules, move, take, sent, opened, stopped: () => stopped, kept: () => kept, list: () => desk.list() };
}

test('V1\'s open work comes to the desk: a runner at work goes on, the rest waits, and V1 keeps none of it open', async t => {
  const r = await both(t), { v1 } = r;
  v1.chat.asked = ['결제 화면을 새로 만들어줘'];
  const busy = await v1.call('runner_start', { project: v1.allowed, title: '결제', task: 'build it', new_task: { title: '결제 화면', steps: ['하기'] } });
  const rest = await v1.call('runner_start', { project: v1.allowed, title: '로그인', task: 'build it', new_task: { title: '로그인 화면', steps: ['하기'] } });
  await v1.call('task_upsert', { task: rest.task, steps: [{ text: '틀 잡기', state: 'done' }, { text: '오류 문구' }] });
  const alone = await v1.call('task_upsert', { title: '문서 정리' });
  const closed = await v1.call('task_upsert', { title: '끝난 일' });
  await v1.call('task_upsert', { task: closed.task, status: 'done', summary: '끝' });
  await v1.queue.add(v1.entry.id, { action: 'runner_start', args: { project: v1.allowed, title: '밤 작업', task: '밤에 돌릴 시험' }, in_minutes: 60, note: '밤 시험' });
  await r.rules.change({ op: 'add', text: 'main에 바로 푸시하지 않는다' }, { by: 'user' });
  const chats = [...v1.projects.values()].flatMap(project => [...project.chats.values()]), of = id => chats.find(chat => chat.id === id);
  of(busy.runner).work(); of(rest.runner).rest();

  const seen = await r.move.survey();
  assert.deepEqual(seen.items.map(item => [item.title, item.working, item.kind]), [['결제 화면', true, 'task'], ['로그인 화면', false, 'task'], ['문서 정리', false, 'task'], ['밤 시험', false, 'job']]);
  assert.deepEqual([seen.made, seen.rules, seen.questions], [true, 1, 0]);

  assert.deepEqual(await r.take(), { moved: 4, failed: 0, rules: 1 });
  assert.equal(r.stopped(), 1); assert.equal(r.kept(), 'main에 바로 푸시하지 않는다');
  const list = await r.list();
  assert.deepEqual(list.map(item => [item.state, item.hold ?? false, item.to?.chatId ?? (item.to?.fresh ? 'new' : null)]), [['working', false, busy.runner], ['waiting', true, rest.runner], ['choose', false, null], ['waiting', true, 'new']]);
  assert.match(list[1].text, /^이어서 해 줘: 로그인 화면\n\n남은 단계:\n- 오류 문구$/); assert.equal(list[3].text, '밤에 돌릴 시험');
  assert.equal(r.sent.length, 0, 'nothing starts by itself');

  // The runners are the user's own chats now, and nothing of it is open in V1.
  assert.deepEqual([of(busy.runner).role(), of(rest.runner).role()], ['', '']);
  const ledger = await v1.store.ledger(v1.entry.id);
  assert.deepEqual(ledger.tasks.filter(task => ['active', 'waiting'].includes(task.status)), []);
  assert.ok(ledger.tasks.find(task => task.id === alone.task).summary.includes('V2'));
  assert.deepEqual(ledger.runners.map(runner => [runner.state, runner.detached]), [['archived', true], ['archived', true]]);
  assert.deepEqual(await v1.queue.waiting(v1.entry.id), []);
  // Its hourly look, should V1 be turned on again, leaves their worktrees alone.
  await v1.runners.sweep(); assert.deepEqual(v1.tidied, []);

  // The answer of the one at work comes to the desk; the other goes when the user says so.
  of(busy.runner).rest(); r.desk.onChatEvent(list[0].to.projectId, busy.runner, { kind: 'result', status: 'success', text: '결제 화면을 만들었습니다.', at: Date.now() + 1000 });
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await r.list())[0].result, '결제 화면을 만들었습니다.');
  await r.desk.now(list[1].id); assert.equal(r.sent[0].chat, rest.runner);

  assert.deepEqual(await r.take(), { moved: 0, failed: 0, rules: 0 }, 'a second time brings nothing twice');
  assert.equal((await r.list()).length, 4);
});

test('a runner whose chat cannot be opened starts over as a new chat, with what the user had said', async t => {
  const r = await both(t), { v1 } = r;
  v1.chat.asked = ['검색을 빠르게 해줘'];
  const made = await v1.call('runner_start', { project: v1.allowed, title: '검색', task: 'x', new_task: { title: '검색 속도', steps: ['하기'] } });
  for (const project of v1.projects.values()) project.chats.delete(made.runner);
  await r.take();
  const [item] = await r.list();
  assert.deepEqual([item.state, item.hold, item.to.fresh], ['waiting', true, true]);
  assert.match(item.text, /^검색 속도\n\n처음에 한 말:\n- 검색을 빠르게 해줘/);
});

test('a chat the desk already waits on is one request, not two, when V1 had it in between', async t => {
  const r = await both(t), { v1 } = r;
  const made = await v1.call('runner_start', { project: v1.allowed, title: '검색', task: 'x', new_task: { title: '검색', steps: ['하기'] } });
  const chat = [...v1.projects.values()].flatMap(project => [...project.chats.values()]).find(item => item.id === made.runner), to = { projectId: 'p-allowed', root: v1.allowed, chatId: made.runner, agent: 'claude' };
  chat.work(); await r.desk.adopt({ key: 'said-here', text: '검색 고쳐줘', to, working: true });
  assert.equal((await r.take()).moved, 1);
  assert.deepEqual((await r.list()).map(item => [item.text, item.state]), [['검색 고쳐줘', 'working']]);
});

test('what a moved task says, and the rules a new chat is told', () => {
  assert.equal(taskText({ title: '배포', steps: [{ text: '확인', state: 'todo', kind: 'review' }], blockedOn: { what: '승인' } }, { known: true }), '이어서 해 줘: 배포\n\n기다리던 것: 승인');
  assert.equal(rulesNote('', true), ''); assert.match(rulesNote('- 가', true), /^\n\n---\n\[MoonerADE 안내\] .*\n- 가$/); assert.match(rulesNote('- 가', false), /^\n사용자가/);
});

test('only one of the two is on: the plugin switch turns the other off, and each refuses while it is off', { timeout: 100_000 }, async t => {
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-desk-v1-')));
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '', ADE_ORCHESTRATOR: 'on' }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  t.after(async () => { if (child.exitCode === null) { const gone = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await gone; } await fs.rm(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line), headers = { 'Content-Type': 'application/json', Origin: origin };
  const cookie = (await fetch(`${origin}/api/auth`, { method: 'POST', headers, body: JSON.stringify({ token }) })).headers.get('set-cookie').split(';')[0];
  const api = async (action, body = {}) => { const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { ...headers, Cookie: cookie }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };
  const turned = async (builtins, off) => { child.send({ type: 'plugins/terminal', config: { plugins: [], builtins } }); for (let tries = 0; tries < 200; tries++) { if (((await api('desk/state')).body.off === true) === off) return; await new Promise(resolve => setTimeout(resolve, 25)); } assert.fail('not switched'); };

  assert.deepEqual((await api('desk/state')).body, { off: true });
  for (const action of ['desk/send', 'desk/v1/take', 'desk/rules', 'desk/clear']) { const answer = await api(action, { text: '안녕' }); assert.deepEqual([answer.status, answer.body.error.code], [409, 'DESK_OFF'], action); }
  assert.deepEqual((await api('desk/v1')).body, { on: true, made: false, items: [], rules: 0, questions: 0 });

  await turned([], false);
  assert.equal((await api('orch/state')).body.off, true); assert.equal((await api('orch/create')).body.error.code, 'ORCH_OFF');
  assert.equal((await api('desk/rules', { text: '- 커밋은 한국어로' })).status, 200); assert.equal((await api('desk/state')).body.rules, '- 커밋은 한국어로');
  assert.deepEqual((await api('desk/v1/take')).body, { moved: 0, failed: 0, rules: 0 });

  await turned(['orchestrator'], true);
  assert.equal((await api('orch/state')).body.off, undefined);
});
