import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedulerStore } from '../apps/local-server/src/scheduler/store.js';
import { createExecutor } from '../apps/local-server/src/scheduler/executor.js';
import { createIssues } from '../apps/local-server/src/scheduler/issues.js';
import { createDrafts, draftText, withDraft } from '../apps/local-server/src/scheduler/drafts.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';

let n = 0; const newId = () => `id-${String(++n).padStart(8, '0')}`;
const until = async (check, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('timed out'); };

// A fake onestore MCP server: Jira, Teams and the Graph messages of a mailbox. Nothing here reaches a real service.
function fakeMcp() {
  const calls = [], messages = new Map();
  let tick = 0, gate = null;
  const stamp = () => `2026-12-15T00:00:${String(++tick).padStart(2, '0')}Z`;
  const reply = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
  const callTool = async ({ server, tool, args }) => {
    calls.push({ server, tool, args });
    if (gate) await gate;
    if (tool === 'jira_add_comment' && args.issue_key === 'DOWN-1') throw new Error('MCP 서버 onestore이 거절했습니다(HTTP 502).');
    if (tool === 'jira_add_comment') return reply(`댓글을 달았습니다: ${args.issue_key}`);
    if (tool === 'jira_create_issue') return reply('만들었습니다: OPS-99');
    if (tool === 'teams_send_chat_message') return args.chat_id === 'broken' ? { isError: true, content: [{ type: 'text', text: '채팅을 찾을 수 없습니다' }] } : reply('보냈습니다');
    if (tool === 'msgraph_api') {
      const { method, endpoint, body } = args;
      const created = id => { const message = { id, webLink: `https://outlook/${id}`, isDraft: true, body: { contentType: 'HTML', content: '' }, lastModifiedDateTime: stamp() }; messages.set(id, message); return reply(message); };
      if (method === 'POST' && endpoint === '/me/messages') { const id = `m${messages.size + 1}`; created(id); Object.assign(messages.get(id), { subject: body.subject, to: body.toRecipients }); return reply(messages.get(id)); }
      const replyTo = /^\/me\/messages\/([^/]+)\/createReply$/.exec(endpoint);
      if (method === 'POST' && replyTo) { const id = `r${messages.size + 1}`; created(id); messages.get(id).body.content = '<html><body><div id="divRplyFwdMsg">원문 메일</div></body></html>'; return reply(messages.get(id)); }
      const one = /^\/me\/messages\/([^/?]+)/.exec(endpoint), message = one && messages.get(decodeURIComponent(one[1]));
      if (!message) return { isError: true, content: [{ type: 'text', text: 'not found' }] };
      if (method === 'GET') return reply(message);
      if (method === 'PATCH') { message.body = body.body; message.lastModifiedDateTime = stamp(); return reply(message); }
    }
    return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] };
  };
  // hold(): the tool does not answer until the returned function is called (a send that takes a while).
  const hold = () => { let release; gate = new Promise(resolve => { release = resolve; }); return () => { gate = null; release(); }; };
  return { calls, messages, callTool, hold, editInOutlook: (id, text) => { const message = messages.get(id); message.body.content = withDraft(message.body.content, text); message.lastModifiedDateTime = stamp(); } };
}

async function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'ade-sched-drafts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'scheduler');
  const store = createSchedulerStore({ root: folder, newId });
  const host = { home: () => root, shell: () => ({ id: 'sh', path: '/bin/sh' }), env: () => process.env, changed: () => {}, notify: () => {} };
  const executor = createExecutor({ store, host, pollMs: 20, newId });
  t.after(() => executor.shutdown());
  const issues = createIssues({ root: folder, store, executor, host, newId });
  const mcp = fakeMcp(), timers = [];
  const drafts = createDrafts({ issues, callTool: mcp.callTool, newId, setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; }, clearTimer: timer => { if (timer) timer.cleared = true; } });
  issues.useDrafts(drafts.route);
  executor.extend(issues.extension); executor.extend({ actions: drafts.actions });
  const route = createSchedRoutes({ store, executor, issues, host });
  const { db } = await route('sched/db/create', { db: { template: 'mine' } });
  const { issue } = await route('sched/issue/save', { db: db.id, issue: { title: 'OPS-1 회신', status: 'doing' } });
  const get = async () => (await route('sched/issue/get', { db: db.id, id: issue.id })).issue;
  const runTimers = async () => { for (const timer of timers.splice(0)) if (!timer.cleared) await timer.fn(); };
  return { root, folder, store, executor, issues, drafts, route, mcp, db, issue, get, runTimers };
}

test('our part of an Outlook body is its ade-draft div; the quoted mail around it stays', () => {
  const html = '<html><body><div id="ade-draft">old</div><div id="divRplyFwdMsg"><div>원문</div></div></body></html>';
  const next = withDraft(html, '안녕하세요\n링크: https://x.example/a?b=1 [[파일 링크: 시안.png]] <b>');
  assert.match(next, /<div id="ade-draft">안녕하세요<br>링크: <a href="https:\/\/x\.example\/a\?b=1">https:\/\/x\.example\/a\?b=1<\/a> \[\[파일 링크: 시안\.png\]\] &lt;b&gt;<\/div><div id="divRplyFwdMsg"><div>원문<\/div><\/div>/);
  assert.equal(draftText(next), '안녕하세요\n링크: https://x.example/a?b=1 [[파일 링크: 시안.png]] <b>');
  assert.match(withDraft('<html><body><p>q</p></body></html>', 'a'), /<body><div id="ade-draft">a<\/div><p>q<\/p>/, 'no div yet: ours goes first in the body');
  assert.equal(draftText('<div id="x_ade-draft"><div>a</div>b</div><div>tail</div>'), 'a\nb', 'Outlook may prefix the id, and nested divs are counted');
});

test('an issue confirmed in chat keeps its status when an AI adds a draft', async t => {
  const { route, db, issue, get, mcp } = await setup(t);
  await route('sched/issue/save', { db: db.id, issue: { id: issue.id, status: 'doing', statusConfirmation: { reason: '사용자가 진행 중이라고 확인함', chatId: 'chat-00000002' } } }, 'scheduler');
  await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'other', title: '검토용 기록', body: '검토 내용' }, 'scheduler');
  assert.equal((await get()).status, 'doing');
  assert.equal(mcp.calls.length, 0);
});

test('an AI\'s draft is a version kept apart; the person edits the text and may go back; a new AI version does not overwrite their edit', async t => {
  const { route, db, issue, get, folder } = await setup(t);
  const made = await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-comment', title: '결과 댓글', body: '처리했습니다.', target: { args: { issue_key: 'OPS-1' } } }, 'scheduler');
  assert.equal(made.version, 1);
  let got = await get();
  assert.equal(got.status, 'check', 'a ready draft puts the issue under 확인 필요');
  assert.deepEqual(got.drafts.map(item => [item.channel, item.target.tool, item.target.args.issue_key]), [['jira-comment', 'jira_add_comment', 'OPS-1']]);
  const draftId = made.draft.id;
  await assert.rejects(route('sched/draft/edit', { db: db.id, issue: issue.id, id: draftId, body: 'x' }, 'scheduler'), error => error.status === 404, 'only a person edits');
  await route('sched/draft/edit', { db: db.id, issue: issue.id, id: draftId, body: '처리했습니다. 확인 부탁드립니다.' });
  let draft = await route('sched/draft/get', { db: db.id, issue: issue.id, id: draftId });
  assert.deepEqual([draft.body, draft.original], ['처리했습니다. 확인 부탁드립니다.', '처리했습니다.']);
  // The same channel and title is the same draft: version 2 is kept apart, the person's text stays.
  const second = await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-comment', title: '결과 댓글', body: '배포까지 끝났습니다.' }, 'scheduler');
  assert.deepEqual([second.draft.id, second.version, second.kept], [draftId, 2, true]);
  draft = await route('sched/draft/get', { db: db.id, issue: issue.id, id: draftId });
  assert.deepEqual([draft.body, draft.draft.aiNewer], ['처리했습니다. 확인 부탁드립니다.', 2]);
  assert.equal((await route('sched/draft/get', { db: db.id, issue: issue.id, id: draftId, version: 1 })).body, '처리했습니다.');
  // Going back takes the newest AI version, or the one named.
  assert.equal((await route('sched/draft/revert', { db: db.id, issue: issue.id, id: draftId })).body, '배포까지 끝났습니다.');
  assert.equal((await route('sched/draft/revert', { db: db.id, issue: issue.id, id: draftId, version: 1 })).body, '처리했습니다.');
  draft = await route('sched/draft/get', { db: db.id, issue: issue.id, id: draftId });
  assert.equal(draft.draft.aiNewer, undefined);
  // Not edited since: a new AI version replaces the text.
  await route('sched/draft/save', { db: db.id, issue: issue.id, draft: draftId, channel: 'jira-comment', body: '3판' }, 'scheduler');
  assert.equal((await route('sched/draft/get', { db: db.id, issue: issue.id, id: draftId })).body, '3판');
  const files = readdirSync(path.join(folder, 'db', db.id, 'drafts', issue.id)).sort();
  assert.deepEqual(files, [`${draftId}.md`, `${draftId}.v1.md`, `${draftId}.v2.md`, `${draftId}.v3.md`]);
  got = await get();
  assert.deepEqual(got.history.filter(item => item.kind.startsWith('draft')).map(item => item.kind), ['draft', 'draft-edit', 'draft', 'draft-revert', 'draft-revert', 'draft']);
});

test('a Jira or Teams draft runs only when a person confirms, or an AI the issue gives leave; it then waits under 확인 중', async t => {
  const { route, db, issue, get, mcp } = await setup(t);
  const jira = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-comment', body: '처리했습니다.', target: { args: { issue_key: 'OPS-1' } } }, 'scheduler')).draft;
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id }), /확인이 필요합니다/);
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, confirm: true }, 'scheduler'), error => error.code === 'FORBIDDEN');
  assert.equal(mcp.calls.length, 0);
  const done = await route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, confirm: true });
  assert.deepEqual(mcp.calls.at(-1), { server: 'onestore', tool: 'jira_add_comment', args: { issue_key: 'OPS-1', comment: '처리했습니다.' } });
  assert.deepEqual([done.sent.how, done.status], ['exec', 'waiting']);
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, confirm: true }), /이미 실행한/);
  // With leave, an AI runs a Jira draft itself; never a Teams one.
  await route('sched/issue/allow-ai', { db: db.id, id: issue.id, allow: true });
  const created = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-issue', subject: '배포 요청', body: '내용', target: { args: { project_key: 'OPS', issue_type: 'Task' } } }, 'scheduler')).draft;
  await route('sched/draft/exec', { db: db.id, issue: issue.id, id: created.id, confirm: true }, 'scheduler');
  assert.deepEqual(mcp.calls.at(-1).args, { project_key: 'OPS', issue_type: 'Task', description: '내용', summary: '배포 요청' });
  const teams = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'teams', body: '공유드립니다', target: { args: { chat_id: 'broken' } } }, 'scheduler')).draft;
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: teams.id, confirm: true }, 'scheduler'), error => error.code === 'FORBIDDEN');
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: teams.id, confirm: true }), /채팅을 찾을 수 없습니다/);
  assert.equal((await get()).drafts.find(item => item.id === teams.id).sent, undefined, 'a failed run is not sent');
  const noTarget = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'teams', title: '대상 없음', body: 'x' }, 'scheduler')).draft;
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: noTarget.id, confirm: true }), /필요한 값이 없습니다: chat_id/);
  // A copied draft is marked sent by the person.
  const other = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'other', title: '메모', body: 'x' }, 'scheduler')).draft;
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: other.id, confirm: true }), /복사해서 보내고/);
  await assert.rejects(route('sched/draft/sent', { db: db.id, issue: issue.id, id: other.id }, 'scheduler'), error => error.status === 404);
  assert.equal((await route('sched/draft/sent', { db: db.id, issue: issue.id, id: other.id })).sent.how, 'manual');
});

test('a draft goes once: a second press while it is out is refused, and a failure stays on the draft until the next try', async t => {
  const { route, db, issue, get, mcp } = await setup(t);
  const jira = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-comment', body: '확인했습니다.', target: { args: { issue_key: 'OPS-1' } } }, 'scheduler')).draft;
  const release = mcp.hold();
  const first = route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, confirm: true });
  await until(() => mcp.calls.length === 1);
  assert.ok((await get()).drafts[0].sending, 'the draft says it is going out');
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, confirm: true }), error => error.code === 'CONFLICT' && /보내는 중/.test(error.message));
  release();
  assert.equal((await first).sent.how, 'exec');
  assert.equal(mcp.calls.length, 1, 'posted once');
  let draft = (await get()).drafts[0];
  assert.deepEqual([draft.sending, draft.failed], [undefined, undefined]);
  // A tool that fails: the draft keeps why, and is not sent; the next try starts clean.
  const down = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-comment', title: '다른 댓글', body: 'x', target: { args: { issue_key: 'DOWN-1' } } }, 'scheduler')).draft;
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: down.id, confirm: true }), /HTTP 502/);
  const got = await get();
  draft = got.drafts.find(item => item.id === down.id);
  assert.deepEqual([draft.sent, draft.sending, /HTTP 502/.test(draft.failed.error)], [undefined, undefined, true]);
  assert.equal(got.history.at(-1).kind, 'draft-exec-failed');
  await route('sched/draft/save', { db: db.id, issue: issue.id, draft: down.id, channel: 'jira-comment', body: 'x', target: { args: { issue_key: 'OPS-2' } } }, 'scheduler');
  await route('sched/draft/exec', { db: db.id, issue: issue.id, id: down.id, confirm: true });
  assert.equal((await get()).drafts.find(item => item.id === down.id).failed, undefined);
});

test('a mail draft is never sent from ADE: it is put in Outlook\'s Drafts, and the person\'s edits follow it unless Outlook changed it first', async t => {
  const { route, db, issue, mcp, runTimers, get } = await setup(t);
  const mail = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'mail', subject: 'Re: 시안', to: 'a@example.com', body: '확인했습니다.\n[[파일 링크: 시안.png]]', target: { replyTo: 'orig-1' } }, 'scheduler')).draft;
  let draft = (await get()).drafts[0];
  const id = draft.outlook.messageId;
  assert.ok(id.startsWith('r'), 'a reply draft to the mail it answers');
  assert.match(mcp.messages.get(id).body.content, /<div id="ade-draft">확인했습니다\.<br>\[\[파일 링크: 시안\.png\]\]<\/div><div id="divRplyFwdMsg">원문 메일<\/div>/);
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: mail.id, confirm: true }), /메일은 ADE에서 보내지 않습니다/);
  assert.ok(!mcp.calls.some(call => call.tool !== 'msgraph_api'), 'nothing but Graph draft calls');
  // An edit reaches Outlook after the person stops typing.
  await route('sched/draft/edit', { db: db.id, issue: issue.id, id: mail.id, body: '확인했습니다. 내일 회신드리겠습니다.' });
  await route('sched/draft/edit', { db: db.id, issue: issue.id, id: mail.id, body: '확인했습니다. 내일 회신드리겠습니다!' });
  await runTimers();
  assert.equal(draftText(mcp.messages.get(id).body.content), '확인했습니다. 내일 회신드리겠습니다!');
  assert.match(mcp.messages.get(id).body.content, /divRplyFwdMsg/);
  // Changed in Outlook since: not overwritten; the person picks.
  mcp.editInOutlook(id, 'Outlook에서 고친 글');
  await route('sched/draft/edit', { db: db.id, issue: issue.id, id: mail.id, body: 'ADE에서 고친 글' });
  await runTimers();
  assert.equal(draftText(mcp.messages.get(id).body.content), 'Outlook에서 고친 글');
  draft = (await get()).drafts[0];
  assert.equal(draft.outlook.conflict.outlookText, 'Outlook에서 고친 글');
  assert.equal((await route('sched/draft/outlook', { db: db.id, issue: issue.id, id: mail.id, use: 'outlook' })).body, 'Outlook에서 고친 글');
  assert.equal((await route('sched/draft/get', { db: db.id, issue: issue.id, id: mail.id })).body, 'Outlook에서 고친 글');
  await route('sched/draft/edit', { db: db.id, issue: issue.id, id: mail.id, body: '최종' });
  await runTimers();
  assert.equal(draftText(mcp.messages.get(id).body.content), '최종');
  assert.equal((await get()).drafts[0].outlook.conflict, null);
  // A new mail without one to answer is a new draft with its subject and recipient.
  await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'mail', title: '새 메일', subject: '안내', to: 'b@example.com; c@example.com', body: '안내드립니다.' }, 'scheduler');
  const fresh = [...mcp.messages.values()].find(item => item.subject === '안내');
  assert.deepEqual(fresh.to.map(item => item.emailAddress.address), ['b@example.com', 'c@example.com']);
  await route('sched/draft/sent', { db: db.id, issue: issue.id, id: mail.id });
  assert.equal((await get()).status, 'waiting');
});

test('an issue.draft node writes a version on the run\'s issue', async t => {
  const { route, db, issue } = await setup(t);
  const { workflow } = await route('sched/workflow/upsert', { workflow: { name: '초안', scope: { type: 'global' }, nodes: [{ id: 's', type: 'start' }, { id: 'd', type: 'issue.draft', db: db.id, channel: 'teams', title: '회신', body: '${issue.title} 확인했습니다', target: '{"args": {"chat_id": "19:abc"}}' }], edges: [{ from: 's', to: 'd' }] } });
  const run = await route('sched/run', { id: workflow.id, issue: { db: db.id, id: issue.id }, wait: 20 });
  assert.equal(run.run.status, 'done', run.run.error);
  const got = (await route('sched/issue/get', { db: db.id, id: issue.id })).issue;
  const [draft] = got.drafts;
  assert.deepEqual([draft.channel, draft.target.args.chat_id, draft.versions[0].by], ['teams', '19:abc', `workflow:${workflow.id}`]);
  assert.equal((await route('sched/draft/get', { db: db.id, issue: issue.id, id: draft.id })).body, 'OPS-1 회신 확인했습니다');
});

test('a local Jira draft can be addressed, reviewed and posted without asking an agent', async t => {
  const { db, issue, route, mcp } = await setup(t);
  const ref = { db: db.id, issue: issue.id };
  const { draft } = await route('sched/draft/save', { ...ref, channel: 'jira-issue', title: '등록', body: '' });
  ref.id = draft.id;
  const fields = { project_key: 'OPS', issue_type: 'Task', summary: '검토 요청', tool: 'other' };
  const { target } = await route('sched/draft/edit', { ...ref, fields, body: '최종본' });
  assert.deepEqual(target.args, { project_key: 'OPS', issue_type: 'Task', summary: '검토 요청' });
  const post = reviewed => route('sched/draft/exec', { ...ref, reviewed, confirm: true });
  await assert.rejects(post({ body: '이전', target }), /바뀌었습니다/);
  await assert.rejects(post({ body: '최종본', target: { ...target, args: {} } }), /바뀌었습니다/);
  assert.equal(mcp.calls.length, 0);
  await post({ body: '최종본', target });
  assert.deepEqual(mcp.calls, [{ server: 'onestore', tool: 'jira_create_issue', args: { ...target.args, description: '최종본' } }]);
  await assert.rejects(route('sched/draft/edit', { ...ref, body: '수정' }), /이미 실행/);
});

test('Outlook keeps long messages intact, reads the source link and accepts an edited address', async t => {
  const { db, issue, mcp, route } = await setup(t);
  const ref = { db: db.id, issue: issue.id };
  const { draft } = await route('sched/draft/save', { ...ref, channel: 'mail' });
  const body = '본문'.repeat(12000);
  await route('sched/draft/edit', { ...ref, id: draft.id, body, fields: { to: 'test@example.org', subject: '수정한 제목' } });
  const result = await route('sched/draft/outlook', { ...ref, id: draft.id });
  const message = mcp.messages.get(result.messageId);
  assert.equal(message.subject, '수정한 제목');
  assert.equal(message.to[0].emailAddress.address, 'test@example.org');
  assert.equal(draftText(message.body.content), body);
  const reply = await route('sched/draft/save', { ...ref, channel: 'mail', target: { replyTo: result.messageId } });
  const lookup = { ...ref, id: reply.draft.id };
  await assert.rejects(route('sched/draft/source', lookup, 'scheduler'), /지원하지/);
  assert.equal((await route('sched/draft/source', lookup)).url, message.webLink);
});

test('an issue keeps the creating node even after a later run, and only an active scheduler chat can claim it', async t => {
  const { route, db, store, executor, issues } = await setup(t);
  const ref = { projectId: 'p1', chatId: 'original' };
  const origin = { workflowId: 'flow0001', runId: 'first001', node: 'make' };
  executor.activeNode = value => value?.chatId === 'original' ? origin : undefined;
  store.get = async id => ({ id, nodes: [{ id: 'make', type: 'ai', agent: 'claude' }] });
  store.run = async (_, id) => ({ id, nodes: { make: { chat: id === origin.runId ? ref : { ...ref, chatId: 'later' } } } });
  const create = plugin => route('sched/issue/save', { db: db.id, issue: { title: '처리', _creator: ref } }, plugin);
  const { issue } = await create('scheduler');
  await issues.update(db.id, issue.id, current => { current.history.push({ kind: 'run', workflowId: origin.workflowId, runId: 'second01' }); });
  const detail = await route('sched/issue/get', { db: db.id, id: issue.id });
  assert.equal(detail.chat.creator, true);
  assert.equal(detail.chat.chat.chatId, 'original');
  assert.equal((await route('sched/issue/get', { db: db.id, id: (await create()).issue.id })).chat, null);
});

test('a plugin page (API v6) runs a draft only confirmed by MoonerADE, with what the dialog showed; its edits count as the person', async t => {
  const { route, db, issue, get, mcp } = await setup(t);
  const access = (confirmed = false) => ({ grants: { dbs: [db.name], workflows: [] }, confirmed });
  const jira = (await route('sched/draft/save', { db: db.id, issue: issue.id, channel: 'jira-comment', body: '처리했습니다.', target: { args: { issue_key: 'OPS-1' } } }, 'scheduler')).draft;
  // A plugin without the dialog (or with `confirm` of its own) is refused; so is one that did not say what it showed.
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, confirm: true }, 'my-flow', access()), error => error.code === 'FORBIDDEN');
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id }, 'my-flow', access(true)), error => error.code === 'FORBIDDEN');
  // Its edit is the person's (a page is their screen), so what it reviews afterwards must be the edited text.
  await route('sched/draft/edit', { db: db.id, issue: issue.id, id: jira.id, body: '처리했습니다. 확인 부탁드립니다.' }, 'my-flow', access());
  const { draft } = await route('sched/draft/get', { db: db.id, issue: issue.id, id: jira.id }, 'my-flow', access());
  await assert.rejects(route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, reviewed: { body: '처리했습니다.', target: draft.target } }, 'my-flow', access(true)), error => error.code === 'CONFLICT');
  assert.equal(mcp.calls.length, 0);
  const done = await route('sched/draft/exec', { db: db.id, issue: issue.id, id: jira.id, reviewed: { body: '처리했습니다. 확인 부탁드립니다.', target: draft.target } }, 'my-flow', access(true));
  assert.equal(done.sent.how, 'exec');
  assert.deepEqual(mcp.calls.at(-1).args, { issue_key: 'OPS-1', comment: '처리했습니다. 확인 부탁드립니다.' });
  assert.ok((await get()).history.some(item => item.kind === 'draft-edit'));
});
