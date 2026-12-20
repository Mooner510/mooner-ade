import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { cleanResult, createIssues, pathsIn } from '../apps/local-server/src/scheduler/issues.js';
import { adoptBody, blanksIn, createDrafts, fontOf, ownText, withDraft } from '../apps/local-server/src/scheduler/drafts.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';

// The issue detail a person acts on (docs/SCHEDULER.md "이슈 상세"): the AI's result first, blanks one answer fills in every draft, the files of the
// issue (dropped, made by its runs, found by the DB's folder rule), and an issue event that does not start the same workflow on it again and again.
const posix = process.platform !== 'win32';
let n = 0; const newId = () => `id-${String(++n).padStart(8, '0')}`;
const until = async (check, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('timed out'); };

// A fake Outlook: messages by id, a draft that can be read and patched.
function fakeOutlook() {
  const messages = new Map();
  const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const callTool = async ({ tool, args }) => {
    if (tool !== 'msgraph_api') return { isError: true, content: [{ type: 'text', text: 'unknown' }] };
    const one = /^\/me\/messages\/([^/?]+)/.exec(args.endpoint), message = one && messages.get(decodeURIComponent(one[1]));
    if (!message) return { isError: true, content: [{ type: 'text', text: 'not found' }] };
    if (args.method === 'GET') return reply(message);
    if (args.method === 'PATCH') { message.body = args.body.body; message.lastModifiedDateTime = new Date().toISOString(); return reply(message); }
    return { isError: true, content: [{ type: 'text', text: 'no' }] };
  };
  return { messages, callTool };
}

async function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-detail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'scheduler');
  const store = createSchedulerStore({ root: folder, newId });
  const host = { home: () => root, shell: () => ({ id: 'sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20, newId });
  t.after(() => executor.shutdown());
  const issues = createIssues({ root: folder, store, executor, host, newId, home: root });
  const outlook = fakeOutlook();
  const drafts = createDrafts({ issues, callTool: outlook.callTool, newId, setTimer: () => null, clearTimer: () => {} });
  issues.useDrafts(drafts.route);
  executor.extend(issues.extension); executor.extend({ actions: drafts.actions });
  const route = createSchedRoutes({ store, executor, issues, host });
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: 'ONEads UI 반영', key: 'T-20261210-1', status: 'todo' } });
  const get = async () => route('sched/issue/get', { db: db.id, id: issue.id });
  return { root, folder, store, executor, issues, drafts, route, outlook, db, issue, get };
}

test('an AI result is checked: a conclusion, at most so many todos, buttons of known kinds, blanks with ids', () => {
  const result = cleanResult({ summary: '고수진께 12.22 가능 여부를 회신하세요', todo: ['a', 'b', 'c', 'd', 'e', 'f'], actions: [{ kind: 'open', label: 'Outlook', url: 'https://outlook/x' }, { kind: 'zzz', label: 'x' }, { kind: 'ask', label: '다시 써 줘', text: '더 짧게' }], blanks: [{ id: 'date', question: '12.22까지 되나요?', options: ['가능', '어려움'], suggest: '가능', why: 'Figma 화면 2개' }] });
  assert.equal(result.todo.length, 5);
  assert.deepEqual(result.actions.map(item => item.kind), ['open', 'ask'], 'an unknown kind is dropped');
  assert.deepEqual(result.blanks[0], { id: 'date', question: '12.22까지 되나요?', options: ['가능', '어려움'], suggest: '가능', why: 'Figma 화면 2개' });
  assert.throws(() => cleanResult({ todo: ['x'] }), /결론/);
  assert.throws(() => cleanResult({ summary: 'x', actions: [{ kind: 'open', label: 'x', url: 'javascript:alert(1)' }] }), /http/);
  assert.throws(() => cleanResult({ summary: 'x', blanks: [{ id: '날짜', question: 'x' }] }), /영문/);
  assert.deepEqual(pathsIn('산출물: ~/Documents/작업/a.zip, 그리고 `/Users/me/x/main.html`.'), ['~/Documents/작업/a.zip', '/Users/me/x/main.html']);
});

test('an agent leaves the result; a person cannot write one; an answered blank keeps its answer when the AI asks it again', async t => {
  const { route, db, issue, get } = await setup(t);
  await assert.rejects(route('sched/issue/result', { db: db.id, id: issue.id, result: { summary: 'x' } }), /지원하지 않는/);
  await route('sched/issue/result', { db: db.id, id: issue.id, result: { summary: '회신하세요', blanks: [{ id: 'date', question: '12.22까지 되나요?', suggest: '가능' }] } }, 'scheduler');
  let got = (await get()).issue;
  assert.equal(got.result.summary, '회신하세요');
  assert.equal(got.result.by, 'agent');
  assert.equal(got.history.at(-1).kind, 'result');
  await route('sched/draft/fill', { db: db.id, issue: issue.id, answers: { date: '어려움, 12.29' } });
  await route('sched/issue/result', { db: db.id, id: issue.id, result: { summary: '다시 봤습니다', blanks: [{ id: 'date', question: '12.22까지 되나요?' }, { id: 'zip', question: 'zip으로 보낼까요?' }] } }, 'scheduler');
  got = (await get()).issue;
  assert.deepEqual(got.result.blanks.map(item => item.answer?.text ?? null), ['어려움, 12.29', null]);
});

test('one answer fills every draft that waits on the blank, mail included, and the old [확인 필요] marks are counted', async t => {
  const { route, db, issue, get, drafts } = await setup(t);
  await route('sched/issue/result', { db: db.id, id: issue.id, result: { summary: 's', blanks: [{ id: 'date', question: '12.22까지 되나요?' }] } }, 'scheduler');
  const a = await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'other', title: '회신', body: '반영은 {{빈칸:date}}에 가능합니다. 일정은 {{빈칸:date}} 기준입니다.' }, 'scheduler');
  const b = await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'teams', title: '전달', body: '목표일 {{빈칸:date}}, 형식 [확인 필요: zip]', target: { args: { chat_id: 'c1' } } }, 'scheduler');
  let got = (await get()).issue;
  assert.deepEqual(got.drafts.map(item => [item.blanks, item.checks ?? 0]), [[['date'], 0], [['date'], 1]]);
  assert.deepEqual(blanksIn('x {{빈칸:a}} {{빈칸:b}} {{빈칸:a}}'), ['a', 'b']);
  const out = await route('sched/draft/fill', { db: db.id, issue: issue.id, answers: { date: '12월 22일' } });
  assert.equal(out.drafts, 2);
  assert.equal((await drafts.get(db.id, issue.id, a.draft.id)).body, '반영은 12월 22일에 가능합니다. 일정은 12월 22일 기준입니다.');
  assert.equal((await drafts.get(db.id, issue.id, b.draft.id)).body, '목표일 12월 22일, 형식 [확인 필요: zip]');
  got = (await get()).issue;
  assert.deepEqual(got.drafts.map(item => item.blanks ?? null), [null, null]);
  assert.equal(got.result.blanks[0].answer.text, '12월 22일');
  assert.equal(got.history.at(-1).kind, 'fill');
  assert.ok(got.drafts.every(item => item.filledAt), 'the window reloads a filled draft');
  await assert.rejects(route('sched/draft/fill', { db: db.id, issue: issue.id, answers: { date: '' } }), /채울 답/);
  await assert.rejects(route('sched/draft/fill', { db: db.id, issue: issue.id, answers: { date: 'x' } }, 'scheduler'), /지원하지 않는/, 'only a person answers');
});

test('an Outlook draft the AI made itself is linked by its id: its text comes in and the reply above the quote becomes ours', async t => {
  const { route, db, issue, outlook, drafts, get } = await setup(t);
  outlook.messages.set('m-1', { id: 'm-1', isDraft: true, subject: 'RE: 요청', webLink: 'https://outlook/m-1', toRecipients: [{ emailAddress: { address: 'ko@example.com' } }], body: { contentType: 'HTML', content: '<html><body><p>안녕하세요, 12.22까지 가능합니다.</p><div id="appendonsend"></div><hr><div>원문 메일</div></body></html>' } });
  outlook.messages.set('m-2', { id: 'm-2', isDraft: false, body: { content: '' } });
  const made = await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'mail', target: { messageId: 'm-1' } }, 'scheduler');
  assert.equal((await drafts.get(db.id, issue.id, made.draft.id)).body, '안녕하세요, 12.22까지 가능합니다.');
  const draft = (await get()).issue.drafts[0];
  assert.deepEqual([draft.to, draft.subject, draft.outlook.messageId, draft.outlook.webLink], ['ko@example.com', 'RE: 요청', 'm-1', 'https://outlook/m-1']);
  await assert.rejects(route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'mail', target: { messageId: 'm-2' } }, 'scheduler'), /이미 보낸/);
  // The person's edit goes into Outlook without doubling the reply.
  await drafts.edit(db.id, issue.id, made.draft.id, '12.29까지 가능합니다.');
  await drafts.syncOutlook(db.id, issue.id, made.draft.id);
  const html = outlook.messages.get('m-1').body.content;
  assert.match(html, /<div id="ade-draft">12\.29까지 가능합니다\.<\/div><div id="appendonsend">/);
  assert.doesNotMatch(html, /12\.22/);
  assert.match(html, /원문 메일/);
  assert.equal(ownText('<body><p>위</p><hr><p>아래</p></body>'), '위');
  assert.equal(adoptBody('<body>새 글</body>', 'x'), '<body><div id="ade-draft">x</div></body>');
});

test("a taken-in Outlook draft keeps its writer's font, and keeps it through later edits", () => {
  const html = '<html><body><p style="font-size:10pt;margin:0">안녕하세요</p><p style="font-size:10pt;margin:0">&nbsp;</p><div id="appendonsend"></div><hr><p>원문 메일</p></body></html>';
  const taken = adoptBody(html, '안녕하세요\n12.22까지 가능합니다.');
  assert.match(taken, /<body><div id="ade-draft" style="font-size:10pt">안녕하세요<br>12\.22까지 가능합니다\.<\/div><div id="appendonsend">/);
  assert.match(taken, /원문 메일/, 'the quoted mail stays');
  const edited = withDraft(taken, '12.29까지 가능합니다.');
  assert.match(edited, /<div id="ade-draft" style="font-size:10pt">12\.29까지 가능합니다\.<\/div>/, 'an edit keeps the div and its font');
  assert.equal(fontOf('<p style="font-family:&quot;Aptos&quot;,sans-serif; font-size:11pt; color:red">a</p>'), "font-family:'Aptos',sans-serif;font-size:11pt", 'only the font, entities made safe');
  assert.equal(fontOf('<p style="color:red">a</p><p>b</p>'), '');
});

test('files are linked where they are: dropped ones inside the home, the DB folder rule finds the work folder, a let-go file stays gone', async t => {
  const { route, db, issue, get, root } = await setup(t);
  const work = path.join(root, '작업', '20261210-T-20261210-1');
  mkdirSync(path.join(work, 'out'), { recursive: true });
  writeFileSync(path.join(work, 'README.md'), '# 작업\n');
  writeFileSync(path.join(work, 'out', 'main.html'), '<h1>배너</h1>');
  writeFileSync(path.join(root, 'banner.zip'), 'PK');
  mkdirSync(path.join(root, '.secret'), { recursive: true });
  writeFileSync(path.join(root, '.secret', 'key.txt'), 'x');
  const added = await route('sched/issue/attach', { db: db.id, id: issue.id, paths: [path.join(root, 'banner.zip'), path.join(root, '.secret', 'key.txt'), '/etc/hosts'] });
  assert.deepEqual([added.added, added.skipped], [1, 2], 'only inside the home and never behind a dot folder');
  await assert.rejects(route('sched/issue/attach', { db: db.id, id: issue.id, paths: ['/etc/hosts'] }), /연결할 수 있는 파일이 없습니다/);
  await route('sched/db/update', { id: db.id, set: { folders: ['~/작업/*-${key}'] } });
  let got = await get();
  assert.deepEqual(got.issue.artifacts.map(item => [item.name, item.kind]), [['banner.zip', 'zip'], ['20261210-T-20261210-1', 'dir']]);
  assert.deepEqual(got.issue.artifacts[1].from, { rule: true });
  // A folder lists its files and previews one of them; nothing outside it is read.
  const listed = await route('sched/artifact', { db: db.id, issue: issue.id, index: 1 });
  assert.deepEqual([listed.type, listed.entries.map(item => item.name).sort(), listed.page], ['dir', ['README.md', 'out/main.html'], 'out/main.html']);
  assert.equal((await route('sched/artifact', { db: db.id, issue: issue.id, index: 1, entry: 'README.md' })).text, '# 작업\n');
  assert.equal((await route('sched/artifact', { db: db.id, issue: issue.id, index: 1, entry: '../banner.zip' })).type, 'none');
  // Paths the issue's text names are offered.
  writeFileSync(path.join(root, '시안.png'), 'x');
  await route('sched/issue/note', { db: db.id, id: issue.id, text: '시안은 ~/시안.png에 두었습니다.' }, 'scheduler');
  got = await get();
  assert.deepEqual(got.candidates.map(item => item.name), ['시안.png']);
  // Let go of the rule's folder: it does not come back.
  await route('sched/issue/detach', { db: db.id, id: issue.id, path: got.issue.artifacts[1].path });
  got = await get();
  assert.deepEqual(got.issue.artifacts.map(item => item.name), ['banner.zip']);
  assert.equal(got.issue.unlinked, undefined, 'what the server keeps for itself is not shown');
});

test('what a run about the issue made becomes the issue\'s, and the files of an older run are linked when the issue is opened', { skip: !posix }, async t => {
  const { route, db, issue, get, store, root, issues } = await setup(t);
  writeFileSync(path.join(root, 'report.md'), '# 보고');
  const workflow = (await route('sched/workflow/upsert', { workflow: { name: '산출물', scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, { id: 'sh', type: 'shell', name: 'sh', shell: 'sh', script: `echo "ADE_ARTIFACT: ${path.join(root, 'report.md')}"` }], edges: [{ from: 's', to: 'sh' }] } })).workflow;
  const run = await route('sched/run', { id: workflow.id, issue: { db: db.id, id: issue.id } });
  await until(async () => (await store.run(workflow.id, run.id))?.status === 'done');
  await until(async () => (await get()).issue.artifacts.length === 1);
  let got = (await get()).issue;
  assert.deepEqual([got.artifacts[0].name, got.artifacts[0].from], ['report.md', { workflowId: workflow.id, runId: run.id }]);
  // An issue from before this was made: no files, the run not looked at yet.
  await issues.update(db.id, issue.id, held => { held.artifacts = []; held.scannedRuns = []; });
  got = (await get()).issue;
  assert.deepEqual(got.artifacts.map(item => item.name), ['report.md']);
});

test('an issue event does not start the same workflow on the same issue again soon after; a person still can', async t => {
  const { route, db, issue, store } = await setup(t);
  const workflow = (await route('sched/workflow/upsert', { workflow: { name: '조치', scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, { id: 'f', type: 'finish', status: 'success' }], edges: [{ from: 's', to: 'f' }], triggers: { issue: [{ db: db.id, on: 'status', status: 'fix' }] } } })).workflow;
  const runs = () => store.runs(workflow.id, { limit: 10 });
  await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'fix' } }, 'scheduler');
  await until(async () => (await runs()).length === 1);
  await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'doing' } }, 'scheduler');
  await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'fix' } }, 'scheduler');
  await until(async () => (await runs()).length === 2);
  const [last] = await runs();
  assert.equal(last.status, 'skipped');
  assert.match(last.reason, /같은 이슈 다시 실행 간격 30분/);
  const pressed = await route('sched/run', { id: workflow.id, issue: { db: db.id, id: issue.id } });
  assert.notEqual(pressed.status, 'skipped', 'a button is not held back by it');
  // The interval is the workflow's: 0 lets every event through.
  await route('sched/workflow/patch', { id: workflow.id, set: { settings: { issueCooldownMin: 0 } } });
  await until(async () => (await runs())[0].status !== 'running');
  await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'doing' } }, 'scheduler');
  await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'fix' } }, 'scheduler');
  await until(async () => (await runs()).length === 4);
  assert.notEqual((await runs())[0].status, 'skipped');
});

test('an AI that works on an issue is told how to leave a result the person can act on', async t => {
  const { issues, db, issue } = await setup(t);
  const extra = await issues.extension.promptExtra({ nodes: [] }, { issue: { db: db.id, id: issue.id, title: issue.title } });
  assert.match(extra, /sched_issue_result/);
  assert.match(extra, /\{\{빈칸:id\}\}/);
  assert.match(extra, /Graph로 임시 보관함에 직접 만들지 마세요/);
  assert.match(extra, /ADE_ARTIFACT/);
});

test('the review checklist survives reopening and manual-only moves keep event workflows idle', async t => {
  const { route, db, issue, get, store, executor } = await setup(t);
  const ref = { db: db.id, id: issue.id };
  await route('sched/issue/result', { ...ref, result: { summary: '검토', todo: ['시안 확인', '답장'] } }, 'scheduler');
  const check = { ...ref, at: (await get()).issue.result.at, index: 0, checked: true };
  await assert.rejects(route('sched/issue/check', check, 'scheduler'), /지원하지/);
  await assert.rejects(route('sched/issue/check', { ...check, at: check.at - 1 }), /바뀌었습니다/);
  await route('sched/issue/check', check);
  assert.deepEqual((await get()).issue.result.checked, [0]);
  await route('sched/issue/check', { ...check, checked: false });
  assert.deepEqual((await get()).issue.result.checked, []);
  const runs = [];
  store.list = async () => [{ id: 'watch001', triggers: { issue: [{ db: db.id, on: 'status' }] } }];
  executor.start = async id => { runs.push(id); };
  await route('sched/issue/move', { ...ref, status: 'done', manualOnly: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await get()).issue.status, 'done');
  assert.deepEqual(runs, []);
  await route('sched/issue/move', { ...ref, status: 'doing' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(runs, ['watch001']);
});
