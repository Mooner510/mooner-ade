import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { createIssues, cleanDb, TEMPLATES } from '../apps/local-server/src/scheduler/issues.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';

const posix = process.platform !== 'win32';
const until = async (check, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('timed out'); };
let n = 0; const newId = () => `id-${String(++n).padStart(8, '0')}`;

function setup(t, { clock = null } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-db-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'scheduler'), now = clock ?? Date.now;
  const store = createSchedulerStore({ root: folder, newId, now });
  const changes = [];
  const host = { home: () => root, shell: () => ({ id: 'sh', path: '/bin/sh' }), env: () => process.env, changed: event => changes.push(event), notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20, newId, now });
  t.after(() => executor.shutdown());
  const issues = createIssues({ root: folder, store, executor, host, newId, now });
  executor.extend(issues.extension);
  const route = createSchedRoutes({ store, executor, issues, host });
  const flow = (name, nodes, edges, extra = {}) => route('sched/workflow/upsert', { workflow: { name, scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, ...nodes], edges, ...extra } }).then(value => value.workflow);
  const ends = async (workflowId, runId) => until(async () => { const run = await store.run(workflowId, runId); return run && run.status !== 'running' && run; });
  return { root, folder, store, executor, issues, route, changes, flow, ends };
}

test('a DB is checked: statuses, fields, views and the statuses it points at', () => {
  const mine = cleanDb({ ...TEMPLATES.mine }, { newId });
  assert.deepEqual(mine.statuses.map(item => item.name), ['아직 모름', '곧 하게 됨', '해야 하는 일', '진행 중', '확인 중', '조치 필요', '확인 필요', '완료']);
  assert.deepEqual(mine.statuses.filter(item => item.mine).map(item => item.id), ['todo', 'fix', 'check']);
  assert.deepEqual([mine.askStatus, mine.sentStatus], ['check', 'waiting']);
  assert.throws(() => cleanDb({ name: 'x', statuses: [] }), /상태가 하나 이상/);
  assert.throws(() => cleanDb({ name: 'x', statuses: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] }), /겹칩니다/);
  assert.throws(() => cleanDb({ name: 'x', statuses: [{ id: 'a', name: 'A' }], askStatus: 'zzz' }), /없는 상태/);
  assert.throws(() => cleanDb({ name: 'x', statuses: [{ id: 'a', name: 'A' }], fields: [{ id: 'title', name: '제목', type: 'text' }] }), /기본 필드/);
  assert.throws(() => cleanDb({ name: 'x', statuses: [{ id: 'a', name: 'A' }], fields: [{ id: 'team', name: '팀', type: 'select' }] }), /고를 값/);
  assert.equal(cleanDb({ name: 'x', statuses: [{ id: 'a', name: 'A' }] }, { newId }).views.length, 1, 'a DB always has a view');
});

test('issues are saved, found by key, filtered, searched and sorted; fields keep their kind', async t => {
  const { route, issues } = setup(t);
  const { db } = await route('sched/db/create', { db: { template: 'mine', fields: [{ id: 'team', name: '팀', type: 'select', options: ['ops', 'dev'] }, { id: 'points', name: '점수', type: 'number' }] } });
  assert.equal(db.name, '내 일감');
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { body: 'x' } }), /제목이 필요/);
  const a = (await route('sched/issue/save', { db: db.id, issue: { title: 'OPS-1 회신', key: 'OPS-1', status: '해야 하는 일', priority: '높음', due: '2026-12-10', fields: { 팀: 'ops', points: '3' }, sources: [{ type: 'jira', label: 'OPS-1', url: 'https://jira.example/OPS-1' }, { type: 'mail', label: 'x', url: 'javascript:alert(1)' }] } })).issue;
  assert.deepEqual([a.status, a.priority, a.fields.team, a.fields.points], ['todo', 'high', 'ops', 3]);
  assert.deepEqual(a.sources.map(item => item.url), ['https://jira.example/OPS-1', undefined], 'only a link that opens a page or an app is kept');
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { title: 'y', fields: { team: 'qa' } } }), /ops, dev 중 하나/);
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { title: 'y', status: '없는 상태' } }), /이 DB에 없습니다/);
  // The same key is the same issue.
  const again = await route('sched/issue/save', { db: db.id, issue: { key: 'OPS-1', next: 'Jira 댓글 달기' } });
  assert.deepEqual([again.made, again.issue.id, again.issue.next], [false, a.id, 'Jira 댓글 달기']);
  await route('sched/issue/save', { db: db.id, issue: { title: '팝업 시안 메일', status: 'fix', priority: 'urgent', sources: [{ type: 'mail', label: '메일' }] } });
  await route('sched/issue/save', { db: db.id, issue: { title: '배포 확인', status: 'done', due: '2026-01-01' } });
  const find = async query => (await route('sched/issue/find', { db: db.id, ...query })).issues.map(item => item.title);
  assert.deepEqual(await find({ filter: { mine: true }, sort: { field: 'priority', dir: 'desc' } }), ['팝업 시안 메일', 'OPS-1 회신']);
  assert.deepEqual(await find({ filter: { open: false } }), ['배포 확인']);
  // Two saves can share a millisecond, so the default order (last changed first) may tie: only which issues match is checked here.
  assert.deepEqual((await find({ filter: { source: ['mail'] } })).sort(), ['OPS-1 회신', '팝업 시안 메일'], 'a source whose link was dropped still counts');
  assert.deepEqual(await find({ filter: { due: 'overdue' } }), ['OPS-1 회신'], 'a done issue is never overdue');
  assert.deepEqual(await find({ search: '시안 팝업' }), ['팝업 시안 메일']);
  assert.deepEqual(await find({ search: 'ops-1' }), ['OPS-1 회신'], 'the search reads the key too');
  assert.deepEqual(await find({ filter: { fields: { team: 'ops' } } }), ['OPS-1 회신']);
  assert.deepEqual(await find({ sort: { field: 'status', dir: 'asc' } }), ['OPS-1 회신', '팝업 시안 메일', '배포 확인']);
  // A named view keeps its filter, and the request may narrow it.
  const view = (await route('sched/db/view/upsert', { db: db.id, view: { name: '급한 것', kind: 'board', filter: { priority: ['urgent', 'high'] }, sort: { field: 'due', dir: 'asc' } } })).view;
  assert.equal(view.group, 'status', 'a board groups by status');
  assert.deepEqual(await find({ view: view.id }), ['OPS-1 회신', '팝업 시안 메일']);
  assert.deepEqual(await find({ view: '급한 것', search: '팝업' }), ['팝업 시안 메일']);
  assert.equal((await route('sched/db/get', { id: db.id })).db.views.length, 3);
  await route('sched/db/view/delete', { db: db.id, id: view.id });
  // What stays after a restart.
  const reread = createIssues({ root: path.join(issues.folder(db.id), '..', '..'), store: { list: async () => [], ready: async () => {} } });
  assert.equal((await reread.find(db.id, {})).total, 3);
  // A status that issues use goes only with where they go.
  await assert.rejects(route('sched/db/update', { id: db.id, set: { statuses: TEMPLATES.mine.statuses.filter(item => item.id !== 'fix') } }), /옮길 상태/);
  await route('sched/db/update', { id: db.id, set: { statuses: TEMPLATES.mine.statuses.filter(item => item.id !== 'fix') }, moveTo: 'todo' });
  assert.deepEqual(await find({ filter: { status: ['todo'] } }), ['팝업 시안 메일', 'OPS-1 회신']);
});

test('a person\'s move is kept until an AI acknowledges it: the AI is told, and may not change that status before', async t => {
  const { route, issues } = setup(t);
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: 'A', status: 'todo' } }, 'scheduler');
  await route('sched/issue/move', { db: db.id, id: issue.id, status: 'done' });
  await assert.rejects(route('sched/issue/move', { db: db.id, id: issue.id, status: 'todo' }, 'scheduler'), error => error.status === 404, 'only a person moves');
  const extra = await issues.extension.promptExtra({ nodes: [{ id: 'f', type: 'issue.find', db: db.id }], triggers: {} }, {});
  assert.match(extra, /사용자가 직접 옮긴 이슈/); assert.match(extra, /"해야 하는 일" → "완료"/); assert.match(extra, /sched_issue_ack/);
  assert.equal(await issues.extension.promptExtra({ nodes: [], triggers: {} }, {}), '', 'a workflow that does not use the DB hears nothing');
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'todo' } }, 'scheduler'), error => error.code === 'ISSUE_MOVED');
  assert.equal((await route('sched/issue/save', { db: db.id, issue: { id: issue.id, next: '확인' } }, 'scheduler')).issue.next, '확인', 'other changes go through');
  assert.equal((await route('sched/issue/find', { db: db.id, filter: { moved: true } })).issues.length, 1);
  await assert.rejects(route('sched/issue/ack', { db: db.id, id: issue.id }), error => error.status === 404, 'a person does not acknowledge their own move');
  assert.deepEqual(await route('sched/issue/ack', { db: db.id, id: issue.id, text: '회신을 받아 끝난 일' }, 'scheduler'), { acked: 1 });
  assert.equal(await issues.extension.promptExtra({ nodes: [{ id: 'f', type: 'issue.find', db: db.id }], triggers: {} }, {}), '');
  assert.equal((await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'waiting' } }, 'scheduler')).issue.status, 'waiting');
  const { issue: full } = await route('sched/issue/get', { db: db.id, id: issue.id });
  assert.deepEqual(full.history.map(item => [item.kind, item.who]), [['created', 'AI 에이전트'], ['status', '나'], ['edit', 'AI 에이전트'], ['ack', 'AI 에이전트'], ['status', 'AI 에이전트']]);
  assert.equal(full.moves[0].acked.note, '회신을 받아 끝난 일');
});

test('a question puts the issue under 확인 필요 until a person answers; then it goes back', async t => {
  const { route } = setup(t);
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: 'A', status: 'doing' } });
  await route('sched/issue/ask', { db: db.id, id: issue.id, text: '어느 시안으로 갈까요?', options: ['1안', '2안'], input: false }, 'scheduler');
  let got = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue;
  assert.equal(got.status, 'check');
  const home = await route('sched/home');
  assert.deepEqual(home.asked.map(item => [item.title, item.ask.text]), [['A', '어느 시안으로 갈까요?']]);
  assert.deepEqual(home.mine.map(item => item.title), ['A']);
  await assert.rejects(route('sched/issue/answer', { db: db.id, id: issue.id, option: 'o1' }, 'scheduler'), error => error.status === 404, 'an agent does not answer for the person');
  await assert.rejects(route('sched/issue/answer', { db: db.id, id: issue.id, text: '둘 다' }), /선택지 중에서/);
  await route('sched/issue/answer', { db: db.id, id: issue.id, option: '2안' });
  got = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue;
  assert.deepEqual([got.status, got.ask, got.lastAnswer.option], ['doing', null, '2안']);
  assert.deepEqual((await route('sched/home')).asked, []);
});

test('a chat confirmation survives a restart and only a user can approve a conflicting status', async t => {
  const { route, issues, folder, store } = setup(t);
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: 'A', key: 'A-1', status: 'doing', body: 'Original' } });
  const params = { db: db.id, id: issue.id };
  const save = (set, plugin = 'scheduler') => route('sched/issue/save', { db: db.id, issue: { id: issue.id, ...set } }, plugin);
  const get = () => route('sched/issue/get', params).then(result => result.issue);
  const statusConfirmation = { reason: '사용자가 완료했다고 알려 줌', chatId: 'chat-00000001', confirmedAt: '2026-12-17T07:00:00Z' };
  await save({ status: 'done', statusConfirmation });
  await save({ status: 'done', statusConfirmation });
  assert.equal((await get()).history.filter(item => item.confirmation).length, 1, 'retry does not duplicate confirmation');
  const reread = createIssues({ root: folder, store });
  const saved = (await reread.route('sched/issue/get', params, 'scheduler')).issue;
  const [confirmed] = saved.userConfirmations;
  assert.deepEqual([confirmed.status, confirmed.reason, confirmed.source, confirmed.chatId, confirmed.protected], ['done', statusConfirmation.reason, 'user-confirmed-in-chat', statusConfirmation.chatId, true]);
  assert.ok((await route('sched/home')).userConfirmations.some(item => item.issue === issue.id && item.id === confirmed.id), 'home includes an already completed issue');
  const workflow = { nodes: [{ id: 'save', type: 'issue.save', db: db.id }], triggers: {} };
  assert.match(await issues.extension.promptExtra(workflow, {}), /사용자가 완료했다고 알려 줌/);
  await route('sched/issue/ack', { ...params, text: '확인' }, 'scheduler');
  const blocked = error => error.code === 'ISSUE_STATUS_CONFIRMED';
  await assert.rejects(save({ status: 'doing', body: 'Rejected update' }), blocked);
  await assert.rejects(issues.extension.actions['issue.save']({ db: db.id, match: 'key', key: 'A-1', set: { status: 'doing', body: 'Rejected node update' } }, {
    context: {}, run: { workflowId: 'workflow-0001' }, log: { write: async () => {} }
  }), blocked);
  assert.equal((await get()).body, 'Original', 'rejected mixed changes do not leak into cache');
  await assert.rejects(issues.saveIssue(db.id, { id: issue.id, status: 'doing', statusConfirmation }, { by: 'agent', creator: { workflowId: 'workflow-0001' } }), { code: 'FORBIDDEN' });
  const ask = evidence => route('sched/issue/ask', { ...params, text: '상태를 재검토해 주세요.', statusChange: { to: 'doing', evidence } }, 'scheduler');
  await assert.rejects(ask(' '), { code: 'INVALID_INPUT' });
  const question = await ask('다시 열렸다는 새 요청');
  assert.deepEqual(await ask('다시 열렸다는 새 요청'), question);
  assert.equal((await get()).status, 'done');
  assert.equal((await route('sched/home')).asked[0].ask.id, question.asked);
  await assert.rejects(route('sched/issue/answer', { ...params, askId: question.asked, option: 'approve' }, 'scheduler'), { status: 404 });
  await assert.rejects(route('sched/issue/answer', { ...params, askId: 'stale-question', option: 'approve' }), { code: 'CONFLICT' });
  await route('sched/issue/answer', { ...params, askId: question.asked, option: 'keep' });
  await assert.rejects(ask('다시 열렸다는 새 요청'), { code: 'CONFLICT' });
  assert.equal((await get()).status, 'done');
  const next = await ask('지난 승인 이후 새 의뢰가 도착');
  await route('sched/issue/answer', { ...params, askId: next.asked, option: 'approve' });
  const approved = await get();
  assert.equal(approved.status, 'doing');
  assert.deepEqual(approved.userConfirmations.map(item => [item.source, item.protected]), [['user-confirmed-in-issue', true], ['user-confirmed-in-chat', false]]);
  await assert.rejects(save({ status: 'done' }), blocked);
  await route('sched/issue/move', { ...params, status: 'done' });
  assert.equal((await get()).userConfirmations.some(item => item.protected), false, 'direct user moves replace the protected status');
  await save({ status: 'done', statusConfirmation });
  assert.equal((await get()).history.at(-1).from, 'done', 'an existing card can be confirmed in place');
});

test('an issue event starts the workflows that listen, never the one that made the change, one run per issue; a failed run marks the issue', { skip: !posix }, async t => {
  const { route, flow, ends, store } = setup(t);
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  // On a new issue: write its title back and move it, which is the workflow's own change and starts nothing more.
  const triage = await flow('분류', [
    { id: 'x', type: 'shell', name: 'x', script: 'echo "seen $ADE_ISSUE_TITLE"' },
    { id: 'm', type: 'issue.save', db: db.id, match: 'issue', set: { status: 'soon', next: '${nodes.x.output|trim}' } }
  ], [{ from: 's', to: 'x' }, { from: 'x', to: 'm' }], { triggers: { issue: [{ db: db.id, on: 'created' }, { db: db.id, on: 'status', status: 'soon' }] } });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: '새 메일' } });
  const [run] = await until(async () => { const runs = await store.runs(triage.id); return runs.length && runs[0].status !== 'running' && runs; });
  assert.equal(run.status, 'done', run.error); assert.equal(run.trigger, 'event'); assert.equal(run.issue.id, issue.id);
  let got = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue;
  assert.deepEqual([got.status, got.next], ['soon', 'seen 새 메일']);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await store.runs(triage.id)).length, 1, 'its own status change did not start it again');
  // A person's move to 곧 하게 됨 is an event it listens to.
  await route('sched/issue/move', { db: db.id, id: issue.id, status: 'todo' });
  await route('sched/issue/move', { db: db.id, id: issue.id, status: 'soon' });
  await until(async () => (await store.runs(triage.id)).length === 2);
  // A run about an issue that fails marks it; the button runs it again and a good end clears the mark.
  const broken = await flow('초안', [{ id: 'x', type: 'shell', name: 'x', script: 'test -f /nonexistent-flag' }], [{ from: 's', to: 'x' }]);
  const failed = await route('sched/run', { id: broken.id, issue: { db: db.id, id: issue.id }, wait: 20 });
  assert.equal(failed.run.status, 'failed');
  got = await until(async () => { const value = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue; return value.failed && value; });
  assert.deepEqual([got.failed.workflowId, got.failed.name], [broken.id, '초안']);
  assert.ok((await route('sched/home')).mine.some(item => item.id === issue.id && item.failed));
  await route('sched/workflow/upsert', { workflow: { ...broken, nodes: broken.nodes.map(node => node.type === 'shell' ? { ...node, script: 'true' } : node) } });
  assert.equal((await route('sched/run', { id: broken.id, issue: { db: db.id, id: issue.id }, wait: 20 })).run.status, 'done');
  got = await until(async () => { const value = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue; return !value.failed && value; });
  assert.deepEqual(got.history.filter(item => item.kind === 'run').map(item => item.status).slice(-2), ['failed', 'done']);
  // One run per issue: a second start for the same issue is refused while the first runs.
  const slow = await flow('느림', [{ id: 'x', type: 'shell', script: 'sleep 1' }], [{ from: 's', to: 'x' }], { settings: { concurrent: true } });
  const first = await route('sched/run', { id: slow.id, issue: { db: db.id, id: issue.id } });
  await assert.rejects(route('sched/run', { id: slow.id, issue: { db: db.id, id: issue.id } }), /이 이슈로 이미 실행 중/);
  assert.deepEqual((await route('sched/issue/get', { db: db.id, id: issue.id })).runs.map(item => item.runId), [first.id]);
  await ends(slow.id, first.id);
});

test('issue nodes find, save by key, note, ask and remove; ${loop.item} reads what was found', { skip: !posix }, async t => {
  const { route, flow, ends } = setup(t);
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  const collect = await flow('수집', [
    { id: 'l', type: 'loop', mode: 'each', list: '[{"key":"M-1","title":"첫 메일"},{"key":"M-2","title":"둘째 메일"},{"key":"M-1","title":"첫 메일 (다시)"}]' },
    { id: 'save', type: 'issue.save', db: db.id, match: 'key', key: '${loop.item|json:key}', set: { title: '${loop.item|json:title}', status: '아직 모름' } }
  ], [{ from: 's', to: 'l' }, { from: 'l', to: 'save', handle: 'body' }, { from: 'save', to: 'l' }]);
  let run = await ends(collect.id, (await route('sched/run', { id: collect.id })).id);
  assert.equal(run.status, 'done', run.error);
  const found = (await route('sched/issue/find', { db: db.id, sort: { field: 'key', dir: 'asc' } })).issues;
  assert.deepEqual(found.map(item => [item.key, item.title]), [['M-1', '첫 메일 (다시)'], ['M-2', '둘째 메일']], 'the same key is the same issue');
  const each = await flow('정리', [
    { id: 'f', type: 'issue.find', name: 'found', db: db.id, query: { status: ['unknown'], text: '첫' } },
    { id: 'l', type: 'loop', mode: 'each', list: '${nodes.found.output}' },
    { id: 'note', type: 'issue.note', db: db.id, issue: '${loop.item|json:id}', text: '확인함: ${loop.item|json:title}' },
    { id: 'q', type: 'issue.ask', db: db.id, issue: '${loop.item|json:id}', text: '내 일인가요?', options: ['예', '아니요'] },
    { id: 'rm', type: 'issue.find', name: 'other', db: db.id, query: { text: '둘째' } },
    { id: 'gone', type: 'issue.remove', db: db.id, issue: '${nodes.other.output|json:0.id}' }
  ], [{ from: 's', to: 'f' }, { from: 'f', to: 'l' }, { from: 'l', to: 'note', handle: 'body' }, { from: 'note', to: 'q' }, { from: 'q', to: 'l' }, { from: 'l', to: 'rm', handle: 'done' }, { from: 'rm', to: 'gone' }]);
  run = await ends(each.id, (await route('sched/run', { id: each.id })).id);
  assert.equal(run.status, 'done', run.error);
  const [left] = (await route('sched/issue/find', { db: db.id })).issues;
  assert.equal((await route('sched/issue/find', { db: db.id })).total, 1);
  const full = (await route('sched/issue/get', { db: db.id, id: left.id })).issue;
  assert.deepEqual([full.status, full.ask.text], ['check', '내 일인가요?']);
  assert.ok(full.history.some(item => item.kind === 'note' && item.text === '확인함: 첫 메일 (다시)' && item.who === '정리'));
  // A node that names no issue in a run without one fails clearly.
  const lost = await flow('길 잃음', [{ id: 'n', type: 'issue.note', db: db.id, text: 'x' }], [{ from: 's', to: 'n' }]);
  run = await ends(lost.id, (await route('sched/run', { id: lost.id })).id);
  assert.match(run.error, /어느 이슈인지 모릅니다/);
  // A workflow may not point at a DB that is not there, and a DB a workflow uses is not deleted.
  await assert.rejects(flow('없음', [{ id: 'n', type: 'issue.note', db: 'db-missing-01', text: 'x' }], [{ from: 's', to: 'n' }]), /없는 이슈 DB/);
  await assert.rejects(route('sched/db/delete', { id: db.id }), /쓰는 워크플로가 있습니다: 수집, 정리, 길 잃음/);
});

test('who may do what: an installed plugin does not see issue DBs, the AI never sets its own Jira leave, a deleted DB is kept aside', async t => {
  const { route, folder } = setup(t);
  const { db } = await route('sched/db/create', { db: { name: '배포', statuses: [{ id: 'a', name: 'A', mine: true }] } }, 'scheduler');
  assert.equal(db.createdBy, 'agent');
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: 'x' } });
  await assert.rejects(route('sched/issue/find', { db: db.id }, 'some-plugin'), error => error.status === 404);
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { title: 'y' } }, 'some-plugin'), error => error.status === 404);
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { id: issue.id, allowAi: true } }, 'scheduler'), error => error.code === 'FORBIDDEN');
  await assert.rejects(route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: true }, 'scheduler'), error => error.status === 404);
  assert.deepEqual(await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: true }), { allowAi: true });
  assert.equal((await route('sched/issue/find', { db: db.id })).issues[0].allowAi, true);
  await route('sched/db/delete', { id: db.id });
  assert.deepEqual((await route('sched/db/list')).dbs, []);
  const [kept] = readdirSync(path.join(folder, 'db-trash'));
  assert.ok(kept.startsWith(db.id) && existsSync(path.join(folder, 'db-trash', kept, 'issues.json')));
});

test('toggling the AI Jira switch back and forth leaves no history, and a person\'s instruction waits for the next run about the issue', async t => {
  const { route, issues } = setup(t);
  const { db } = await route('sched/db/create', { template: 'mine', name: '내 일' });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: '지시' } });
  const count = async () => (await route('sched/issue/get', { db: db.id, id: issue.id })).issue.history.filter(item => item.kind === 'allow-ai').length;
  await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: true });
  assert.equal(await count(), 1);
  await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: false });
  assert.equal(await count(), 0, 'switching it back cancels the record instead of adding one');
  for (let i = 0; i < 5; i++) { await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: true }); await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: false }); }
  assert.equal(await count(), 0);
  await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: true });
  assert.equal(await count(), 1);

  await assert.rejects(route('sched/issue/tell', { db: db.id, id: issue.id, text: '해 줘' }, 'scheduler'), error => error.status === 404, 'an agent does not instruct itself');
  await assert.rejects(route('sched/issue/tell', { db: db.id, id: issue.id, text: '  ' }), /입력/);
  await route('sched/issue/tell', { db: db.id, id: issue.id, text: '12/22 가능한지 다시 조사해 줘' });
  const got = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue;
  assert.equal(got.tells.length, 1);
  assert.ok(got.history.some(item => item.kind === 'tell' && item.by === 'user'));
  const extra = await issues.extension.promptExtra({ nodes: [], triggers: {} }, { issue: { db: db.id, id: issue.id, title: '지시' } });
  assert.match(extra, /아직 처리 안 함[\s\S]*12\/22 가능한지/);
  await issues.extension.runEnded({ id: 'wf', name: 'wf' }, { id: 'r1', status: 'done', startedAt: Date.now() + 1, issue: { db: db.id, id: issue.id } });
  assert.equal((await route('sched/issue/get', { db: db.id, id: issue.id })).issue.tells.length, 0, 'a run that ended well took the instruction');
});

test('a collection is a table shaped by its own fields: no status, no questions, no drafts; its kind never changes', async t => {
  const { route } = setup(t);
  const { db } = await route('sched/db/create', { db: { kind: 'collection', name: '초안 검토', fields: [
    { id: 'kind', name: '종류', type: 'select', options: ['메일', 'Teams'] }, { id: 'ok', name: '확인함', type: 'bool' }, { id: 'meta', name: '메타', type: 'json' }, { id: 'n', name: '순서', type: 'number' }
  ], views: [{ id: 'b', name: '보드', kind: 'board', group: 'status', filter: { status: ['todo'], fields: { ok: 'false' } }, sort: { field: 'priority', dir: 'asc' } }] } });
  assert.deepEqual([db.kind, db.statuses, db.views[0].group, db.views[0].filter, db.views[0].sort.field], ['collection', [], '', { fields: { ok: 'false' } }, 'updatedAt']);
  assert.equal((await route('sched/db/templates')).templates.find(item => item.id === 'table').kind, 'collection');
  // A record needs no title; bool and json fields keep their kind, a JSON text is read as JSON.
  const { issue: a } = await route('sched/issue/save', { db: db.id, issue: { key: 'R-1', fields: { kind: '메일', ok: 'false', meta: '{"to":["a@b"],"n":2}', n: 2 } } });
  const { issue: b } = await route('sched/issue/save', { db: db.id, issue: { title: '둘째', fields: { kind: 'Teams', ok: true, meta: { x: 1 }, n: 1 } } });
  assert.deepEqual(a.fields, { kind: '메일', ok: false, meta: { to: ['a@b'], n: 2 }, n: 2 });
  assert.equal(a.kind, 'collection');
  assert.deepEqual([a.status, a.sources, a.drafts], ['', [], 0], 'a record keeps the shape of an issue, with no status');
  assert.deepEqual((await route('sched/issue/find', { db: db.id, view: 'b' })).issues.map(item => item.id), [a.id], 'the view filters by a bool field');
  assert.deepEqual((await route('sched/issue/find', { db: db.id, sort: { field: 'n', dir: 'asc' } })).issues.map(item => item.id), [b.id, a.id]);
  await assert.rejects(route('sched/issue/save', { db: db.id, issue: { fields: { ok: '아마' } } }), /참\/거짓/);
  // What only an issue DB has is refused.
  for (const part of [{ status: 'todo' }, { priority: 'high' }, { due: '2026-12-31' }, { sources: [] }]) await assert.rejects(route('sched/issue/save', { db: db.id, issue: { id: a.id, ...part } }), error => error.code === 'DB_KIND');
  await assert.rejects(route('sched/issue/ask', { db: db.id, id: a.id, text: '맞나요?' }, 'scheduler'), error => error.code === 'DB_KIND');
  await assert.rejects(route('sched/issue/tell', { db: db.id, id: a.id, text: '고쳐' }), error => error.code === 'DB_KIND');
  await assert.rejects(route('sched/issue/result', { db: db.id, id: a.id, result: { summary: 'x' } }, 'scheduler'), error => error.code === 'DB_KIND');
  await assert.rejects(route('sched/issue/move', { db: db.id, id: a.id, status: 'x' }), error => error.code === 'DB_KIND');
  await assert.rejects(route('sched/draft/get', { db: db.id, id: a.id, draft: 'x' }), error => error.code === 'DB_KIND');
  // The kind stays: an update with other statuses or another kind changes neither.
  const { db: kept } = await route('sched/db/update', { id: db.id, set: { kind: 'issue', statuses: [{ id: 'a', name: 'A' }], name: '초안 검토 2' } });
  assert.deepEqual([kept.kind, kept.statuses, kept.name], ['collection', [], '초안 검토 2']);
  const { db: plain } = await route('sched/db/create', { db: { template: 'blank' } });
  const { db: still } = await route('sched/db/update', { id: plain.id, set: { kind: 'collection' } });
  assert.equal(still.kind, 'issue');
});

test('a run takes an input: ${input.*} in its nodes, ADE_INPUT in a shell, kept on the run', { skip: !posix }, async t => {
  const { route, flow, ends, store } = setup(t);
  const { db } = await route('sched/db/create', { db: { kind: 'collection', name: '기록', fields: [{ id: 'say', name: '말', type: 'text' }, { id: 'raw', name: '원본', type: 'json' }] } });
  const wf = await flow('입력', [
    { id: 'sh', type: 'shell', name: 'sh', script: 'printf "%s" "$ADE_INPUT"' },
    { id: 'save', type: 'issue.save', db: db.id, match: 'new', set: { title: '${input.record.title}', fields: { say: '${input.say}/${input.missing|default:없음}', raw: '${input}' } } }
  ], [{ from: 's', to: 'sh' }, { from: 'sh', to: 'save' }]);
  const input = { say: '그대로 진행', record: { title: '레코드' } };
  const started = await route('sched/run', { id: wf.id, input });
  const run = await ends(wf.id, started.id);
  assert.equal(run.status, 'done', run.error);
  assert.deepEqual(run.input, input, 'the run keeps its input');
  const [made] = (await route('sched/issue/find', { db: db.id })).issues;
  assert.equal(made.title, '레코드');
  assert.equal(made.fields.say, '그대로 진행/없음', 'a key the input lacks reads as empty, so default fills it');
  assert.deepEqual(made.fields.raw, input);
  assert.equal((await store.readOutput(wf.id, run.id, null, 'sh')).trim(), JSON.stringify(input));
  await assert.rejects(route('sched/run', { id: wf.id, input: [1, 2] }), /JSON 객체/);
  await assert.rejects(route('sched/run', { id: wf.id, input: { big: 'x'.repeat(40 * 1024) } }), /32KB/);
});

test('a plugin of API v6 reaches only the DBs and workflows its plugin.json declares, and acts there as the person', async t => {
  const { route, flow } = setup(t);
  const mine = (await route('sched/db/create', { db: { template: 'mine' } })).db;
  const other = (await route('sched/db/create', { db: { template: 'table', name: '비밀' } })).db;
  const allowed = await flow('초안 만들기', [], []), hidden = await flow('다른 일', [], []);
  const access = { grants: { dbs: [mine.name, '새 표'], workflows: ['초안 만들기'] }, confirmed: false };
  const ask = (action, input = {}) => route(action, input, 'my-flow', access);
  const forbidden = error => error.code === 'FORBIDDEN';
  // Lists show only what was declared; the rest is refused, by id or name alike.
  assert.deepEqual((await ask('sched/db/list')).dbs.map(item => item.id), [mine.id]);
  assert.deepEqual((await ask('sched/list')).workflows.map(item => item.id), [allowed.id]);
  await assert.rejects(ask('sched/db/get', { id: other.id }), forbidden);
  await assert.rejects(ask('sched/issue/find', { db: other.id }), forbidden);
  await assert.rejects(ask('sched/issue/save', { db: other.id, issue: { title: 'x' } }), forbidden);
  await assert.rejects(ask('sched/run', { id: hidden.id }), forbidden);
  await assert.rejects(ask('sched/run', { id: allowed.id, issue: { db: other.id, id: 'x' } }), forbidden);
  // What a v6 plugin may never do, even on its own DB: change a workflow or the DB itself.
  await assert.rejects(ask('sched/workflow/upsert', { workflow: { name: 'x' } }), error => error.code === 'NOT_FOUND');
  await assert.rejects(ask('sched/db/update', { id: mine.id, set: { name: 'y' } }), error => error.code === 'NOT_FOUND');
  await assert.rejects(ask('sched/issue/allow-ai', { db: mine.id, id: 'x', allow: true }), error => error.code === 'NOT_FOUND');
  // A DB it declared by a name not yet taken may be made, once; another name may not.
  await assert.rejects(ask('sched/db/create', { db: { template: 'table', name: '다른 표' } }), forbidden);
  const made = (await ask('sched/db/create', { db: { template: 'table', name: '새 표' } })).db;
  assert.equal(made.kind, 'collection');
  await assert.rejects(ask('sched/db/create', { db: { template: 'table', name: '새 표' } }), error => error.code === 'CONFLICT');
  // Records of its DB: saved, moved (recorded as a person's move, by the plugin) and run with an input.
  const { issue } = await ask('sched/issue/save', { db: mine.id, issue: { title: 'OPS-2 회신', status: 'todo' } });
  await ask('sched/issue/move', { db: mine.id, id: issue.id, status: 'doing' });
  const got = (await ask('sched/issue/get', { db: mine.id, id: issue.id })).issue;
  assert.equal(got.status, 'doing');
  assert.deepEqual(got.moves.map(item => [item.from, item.to]), [['todo', 'doing']], 'a person\'s move, which an AI must acknowledge');
  assert.equal(got.history.find(item => item.kind === 'status')?.by, 'plugin:my-flow');
  const run = await ask('sched/run', { id: allowed.id, input: { record: issue.id }, wait: 5 });
  assert.equal(run.run?.status ?? run.status, 'done');
  // What only an AI reports stays the AI's.
  await assert.rejects(ask('sched/issue/result', { db: mine.id, id: issue.id, result: { summary: 'x' } }), error => error.code === 'NOT_FOUND');
});
