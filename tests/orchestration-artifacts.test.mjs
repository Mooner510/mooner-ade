import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactTitle, artifactUrl, createArtifacts, isArtifactWrite, orchestratorTask } from '../apps/local-server/src/orchestration/artifacts.js';
import { lastTurn } from '../apps/local-server/src/orchestration/autopost.js';

const PUBLISHED = 'Published C:\\x\\lobby-board\\index.html at https://claude.ai/artifact/Nir5kzXem2h7ieUTTLqyfU (Version 1, version id 1796993718-b474) Icon: "map".\n\nLive subscription: none';
const OPENED = 'Opened the Artifact at https://claude.ai/artifact/Nir5kzXem2h7ieUTTLqyfU for the user. Nothing was published or changed.';

test('a publish or an open of the Artifact tool gives its page; reads, errors and refusals give none', () => {
  const url = 'https://claude.ai/artifact/Nir5kzXem2h7ieUTTLqyfU';
  assert.equal(artifactUrl('Artifact', { file_path: 'C:\\x\\index.html' }, { content: PUBLISHED }), url);
  assert.equal(artifactUrl('Artifact', { action: 'open', url }, { content: OPENED }), url);
  assert.equal(artifactUrl('Artifact', { action: 'list' }, { content: `- page — ${url}` }), null);
  assert.equal(artifactUrl('Artifact', { file_path: 'x' }, { content: 'Permission to edit x has been denied, so it can\'t be published with edits. Nothing was published.' }), null);
  assert.equal(artifactUrl('Artifact', { file_path: 'x' }, { content: '<tool_use_error>nope</tool_use_error>' }), null);
  assert.equal(artifactUrl('Artifact', { file_path: 'x' }, { isError: true, content: PUBLISHED }), null);
  assert.equal(artifactUrl('mcp__claude-artifacts__publish_version', {}, { content: JSON.stringify({ url: 'https://claude.ai/artifact/AbCdEf123' }) }), 'https://claude.ai/artifact/AbCdEf123');
  assert.equal(artifactUrl('mcp__claude-artifacts__read_artifact', {}, { content: url }), null);
  assert.equal(artifactUrl('Artifact', {}, { content: 'at https://claude.ai/artifact/preview' }), null);
  assert.equal(isArtifactWrite('mcp__orchestrator__task_upsert', {}), false);
});

test('a page is named by its title, else the <title> of what it sent or of its file, else its description', async () => {
  assert.equal(await artifactTitle({ title: '  로비 시안 ' }), '로비 시안');
  assert.equal(await artifactTitle({ content: '<html><head><title>Lite &amp; lobby</title>' }), 'Lite & lobby');
  assert.equal(await artifactTitle({ file_path: 'C:\\x\\index.html', description: 'desc' }, async () => '<title>라이트 서버 로비 시안</title>'), '라이트 서버 로비 시안');
  assert.equal(await artifactTitle({ file_path: 'C:\\x\\index.html', description: 'desc' }, async () => { throw new Error('gone'); }), 'desc');
  assert.equal(await artifactTitle({}), '');
});

const ledger = { tasks: [{ id: '8959a93e-acf2-4b60-a373-eb355d1370c1', title: 'lobby' }, { id: 'aaaa1111-0000', title: 'other' }], runners: [{ id: '77ec9277-21bd-4491-bdf2-363004b0d764', projectId: 'p', taskId: '8959a93e-acf2-4b60-a373-eb355d1370c1' }] };
const use = (id, name, input) => ({ kind: 'message', role: 'assistant', blocks: [{ type: 'tool_use', id, name, input }] });

test('an orchestrator\'s page belongs to the task its turn is about', () => {
  // The real case: a notice of ADE about the runner started the turn, and the orchestrator published the runner's page itself.
  const notice = [{ kind: 'user', by: 'ade', text: '[ADE orchestration] ADE wrote this notice, not the user. - runner 77ec9277 "Goal: …" (claude, archive) reported done: "…"' }, use('a', 'Skill', {}), use('b', 'Artifact', { file_path: 'x' })];
  assert.equal(orchestratorTask(notice, 2, ledger), '8959a93e-acf2-4b60-a373-eb355d1370c1');
  // A call that named a task in the same turn wins over the notice.
  const named = [notice[0], use('c', 'mcp__orchestrator__report_read', { task_id: 'aaaa1111' }), use('d', 'Artifact', {})];
  assert.equal(orchestratorTask(named, 2, ledger), 'aaaa1111-0000');
  // A result that returned the task.
  const returned = [{ kind: 'user', text: 'do it' }, use('e', 'mcp__orchestrator__runner_send', { runner: 'zzzz9999', message: 'x' }), { kind: 'tool_result', toolUseId: 'e', content: JSON.stringify({ runner: 'r', task: '8959a93e-acf2-4b60-a373-eb355d1370c1' }) }, use('f', 'Artifact', {})];
  assert.equal(orchestratorTask(returned, 3, ledger), '8959a93e-acf2-4b60-a373-eb355d1370c1');
  // The user's own words start the turn and name nothing: no task (an earlier turn's task is not looked at).
  const own = [use('g', 'mcp__orchestrator__task_upsert', { task: 'aaaa1111' }), { kind: 'user', text: '아티팩트 만들어 줘' }, use('h', 'Artifact', {})];
  assert.equal(orchestratorTask(own, 2, ledger), undefined);
});

function rig({ role, events, tasks = ledger.tasks.map(task => ({ ...task })) }) {
  const state = { tasks, runners: ledger.runners }, journal = [], made = [];
  const store = { ledger: async () => state, mutate: async (_id, change) => change(state), journal: async (_id, record) => { journal.push(record); } };
  let changed = 0;
  const host = { chat: () => ({ storedEvents: () => events }), member: () => ({ role, orchId: 'o1' }), createTask: async (_id, args) => { const id = `new-${made.length}`; made.push(args); state.tasks.push({ id, title: args.title }); return { task: id }; }, changed: () => { changed++; } };
  return { api: createArtifacts({ store, host }), state, journal, made, changed: () => changed };
}

test('a runner\'s page goes on its task once, and the orchestrator opening it again adds nothing', async () => {
  const events = [use('p1', 'Artifact', { file_path: 'x', title: '로비 시안' })];
  const r = rig({ role: 'runner', events });
  await r.api.look('p', '77ec9277-21bd-4491-bdf2-363004b0d764', { kind: 'tool_result', toolUseId: 'p1', content: PUBLISHED }, { role: 'runner', orchId: 'o1' });
  const task = r.state.tasks.find(item => item.id.startsWith('8959'));
  assert.deepEqual(task.artifacts.map(page => [page.url, page.title, page.by]), [['https://claude.ai/artifact/Nir5kzXem2h7ieUTTLqyfU', '로비 시안', '77ec9277-21bd-4491-bdf2-363004b0d764']]);
  assert.equal(r.changed(), 1);
  // The orchestrator opens the same page in a turn of the user's own words: it stays on the runner's task, no task is made.
  const again = rig({ role: 'orchestrator', events: [{ kind: 'user', text: '아티팩트 안 떠 있다' }, use('o1', 'Artifact', { action: 'open', url: 'https://claude.ai/artifact/Nir5kzXem2h7ieUTTLqyfU' })], tasks: r.state.tasks });
  await again.api.look('h', 'orch-chat', { kind: 'tool_result', toolUseId: 'o1', content: OPENED }, { role: 'orchestrator', orchId: 'o1' });
  assert.equal(again.made.length, 0);
  assert.equal(task.artifacts.length, 1);
});

test('an orchestrator\'s page about no task becomes a finished task of its own', async () => {
  const r = rig({ role: 'orchestrator', events: [{ kind: 'user', text: '페이지로 만들어 줘' }, use('q', 'Artifact', { file_path: 'x', description: '요약 페이지' })] });
  await r.api.look('h', 'orch-chat', { kind: 'tool_result', toolUseId: 'q', content: PUBLISHED }, { role: 'orchestrator', orchId: 'o1' });
  assert.equal(r.made.length, 1);
  assert.equal(r.made[0].status, 'done');
  assert.equal(r.state.tasks.at(-1).artifacts[0].by, 'orchestrator');
  assert.equal(r.journal[0].kind, 'artifact');
});

test('a turn that published a page is not also put on the board as a words-only answer', () => {
  const turn = lastTurn([{ kind: 'user', text: '만들어 줘' }, use('x', 'Artifact', { file_path: 'x' })]);
  assert.equal(turn.page, true);
  assert.equal(lastTurn([{ kind: 'user', text: '목록' }, use('y', 'Artifact', { action: 'list' })]).page, false);
});

// The chat's thread (web chat-model.ts) and the board (this module) decide alike which calls publish a page. They cannot share code (the web and the
// server have no common package), and moving the thread's detection to the server would only add risk to the chat, so the two are held equal here.
test('the thread and the board use the same rules for which calls publish a page', async () => {
  const fs = await import('node:fs/promises');
  const read = file => fs.readFile(new URL(file, import.meta.url), 'utf8');
  const web = await read('../apps/web/src/chat-model.ts'), server = await read('../apps/local-server/src/orchestration/artifacts.js');
  const literal = (source, name) => { const found = new RegExp(`const ${name} = (/.+/[a-z]*);`).exec(source); assert.ok(found, name); return found[1]; };
  assert.equal(literal(web, 'ARTIFACT_READ_ACTION'), literal(server, 'READ_ACTION'));
  assert.equal(literal(web, 'ARTIFACT_WRITE_TOOL'), literal(server, 'WRITE_TOOL'));
  assert.match(web, /if \(artifactTool\(name\) === 'Artifact'\) return !\(typeof input\?\.action === 'string' && ARTIFACT_READ_ACTION\.test\(input\.action\)\);/);
  assert.match(server, /artifactToolName\(name\) === 'Artifact' \? !\(typeof input\?\.action === 'string' && READ_ACTION\.test\(input\.action\)\)/);
});
