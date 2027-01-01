// Reports (docs/ORCHESTRATOR.md): the blocks a runner or an orchestrator publishes on a task, what is copied so a report outlives its sources,
// and what is refused (a file outside the working folder, an address that is not an app of this computer, a file name the report does not hold).
// The store and the files are real (a temporary folder, a real Git repository); the local server is replaced by the few things it lends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createLedger } from '../apps/local-server/src/orchestration/ledger.js';
import { chatShown, createReports, lineCounts, REPORTS } from '../apps/local-server/src/orchestration/reports.js';
import { RICH, cardGap, evidence } from '../apps/local-server/src/orchestration/rich.js';
import { appFrameCsp, appFrameHtml, appUrl } from '../apps/local-server/src/orchestration/app-frame.js';
import { orchConfig } from '../apps/local-server/src/orchestration/settings.js';
import { callTool, toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { openProjectMedia } from '../apps/local-server/src/project-files.js';
import { LocalWorkspace } from '../apps/local-server/src/runtime.js';
import { fault } from '../apps/local-server/src/files.js';
import { createOrchRoutes } from '../apps/local-server/src/orchestration/routes.js';
import { createRemoteMedia } from '../apps/local-server/src/remote-media.js';
import { DEVICE } from '../apps/local-server/src/device-role.js';

const run = promisify(execFile);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

async function rig(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-rep-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'), outside = path.join(root, 'outside');
  await fs.mkdir(path.join(repo, 'src'), { recursive: true }); await fs.mkdir(outside);
  const git = (...args) => run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
  await git('init', '-q'); await fs.writeFile(path.join(repo, 'src/a.txt'), 'one\n'); await git('add', '.'); await git('commit', '-q', '-m', 'first');
  let clock = 1000, ids = 0;
  const store = createOrchStore({ root: path.join(root, 'data'), now: () => clock });
  const entry = await store.create({ title: '오케', agent: 'claude', config: orchConfig({ access: 'manual', projects: [repo] }) });
  const changes = [], chats = new Map();
  const chatAt = cwd => ({ cwd, mediaDir: null, state: () => ({ cwd }) });
  chats.set(`home|${entry.chatId}`, chatAt(store.homeDir(entry.id))); chats.set('p1|run-1', chatAt(repo));
  await fs.mkdir(store.homeDir(entry.id), { recursive: true });
  createLedger({ store, host: { runners: async () => [], changed: () => {}, pictures: (orchId, taskId) => reports.pictures(orchId, taskId) } });
  const reports = createReports({ store, now: () => ++clock, newId: () => `report-${++ids}`, host: {
    chat: (projectId, chatId) => chats.get(`${projectId}|${chatId}`),
    media: (place, wanted) => openProjectMedia(new LocalWorkspace(place.cwd), wanted, place.activeCwd),
    file: async (cwd, wanted) => { const workspace = new LocalWorkspace(cwd), target = await workspace.resolve(wanted).catch(() => { throw fault('INVALID_INPUT', 'The file must be inside the working folder.'); }); return { target, rel: path.relative(workspace.root, target) }; },
    git: (cwd, args) => run('git', ['-C', cwd, ...args], { maxBuffer: 4 << 20 }).then(result => result.stdout, () => null),
    reserved: () => [4000], changed: () => changes.push(1) } });
  await store.mutate(entry.id, ledger => {
    ledger.tasks.push({ id: 'task-aaaa', title: '로그인 고치기', status: 'active', steps: [], runnerIds: ['run-1'], reportIds: [], createdAt: 1, updatedAt: 1 }, { id: 'task-bbbb', title: '문서', status: 'active', steps: [], runnerIds: [], reportIds: [], createdAt: 2, updatedAt: 2 });
    ledger.runners.push({ id: 'run-1', orchId: entry.id, chatId: 'run-1', projectId: 'p1', root: repo, cwd: repo, agent: 'claude', title: '정렬 러너', task: '고쳐라', state: 'live', taskId: 'task-aaaa', turns: 0, costUsd: 0 },
      { id: 'run-2', orchId: entry.id, chatId: 'run-2', projectId: 'p1', root: repo, cwd: repo, agent: 'claude', title: '쉬는 러너', task: '없음', state: 'parked', turns: 0, costUsd: 0 });
  });
  chats.set('p1|run-2', chatAt(repo));
  const orch = { projectId: 'home', chatId: entry.chatId, role: 'orchestrator', orch: entry.id }, runner = { projectId: 'p1', chatId: 'run-1', role: 'runner', orch: entry.id };
  const call = (caller, name, args) => callTool(caller, name, args).then(answer => answer.value);
  const assets = id => fs.readdir(path.join(store.reportsDir(entry.id), id, 'assets')).catch(() => []);
  return { root, repo, outside, store, entry, reports, orch, runner, changes, git, assets, publish: args => call(orch, 'report_publish', args), block: (args, caller = runner) => call(caller, 'report_block', args) };
}

test('the tools: a runner adds blocks, an orchestrator publishes', async t => {
  await rig(t);
  const names = role => toolsFor(role).map(tool => tool.name);
  assert.ok(names('orchestrator').includes('report_publish') && names('orchestrator').includes('report_read') && !names('orchestrator').includes('report_block'));
  assert.ok(!names('runner').includes('report_read'));
  assert.ok(names('runner').includes('report_block') && !names('runner').includes('report_publish'));
  assert.deepEqual(names(''), []);
});

test('a runner\'s blocks make the report of its task, and later calls add to it', async t => {
  const r = await rig(t);
  const first = await r.block({ title: '로그인 버튼', blocks: [{ type: 'text', text: '간격을 **8px**로 맞췄습니다.  \n' }, { type: 'metrics', items: [{ label: '테스트', value: 42, sub: '전부 통과', tone: 'ok' }, { label: '시간', value: '1.2s' }] }] });
  assert.deepEqual([first.report, first.blocks], ['report-1', 2]);
  const second = await r.block({ blocks: [{ type: 'ui', spec: [['stats', ['Uptime', '99.9%', 'ok']]] }, { type: 'html', html: '<button class="primary">눌러 보기</button>' }] });
  assert.deepEqual([second.report, second.blocks], ['report-1', 4], 'the same report while it is on the same task');
  const report = await r.reports.read(r.entry.id, 'report-1');
  assert.deepEqual([report.title, report.taskId, report.by, report.blocks.map(block => block.type)], ['로그인 버튼', 'task-aaaa', { kind: 'runner', id: 'run-1', title: '정렬 러너' }, ['text', 'metrics', 'ui', 'html']]);
  assert.equal(report.blocks[0].text, '간격을 **8px**로 맞췄습니다.');
  assert.deepEqual(report.blocks[1].items, [{ label: '테스트', value: '42', sub: '전부 통과', tone: 'ok' }, { label: '시간', value: '1.2s' }]);
  assert.equal(report.blocks[2].code, '[["stats",["Uptime","99.9%","ok"]]]');
  const ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(ledger.reports.map(item => [item.id, item.taskId, item.title, item.blocks]), [['report-1', 'task-aaaa', '로그인 버튼', 4]]);
  assert.deepEqual([ledger.tasks[0].reportIds, ledger.runners[0].reportId], [['report-1'], 'report-1']);
  assert.equal(r.changes.length, 2, 'the windows are told each time');
  // What is not a block is refused whole: nothing of the call is kept.
  await assert.rejects(r.block({ blocks: [{ type: 'text', text: '남지 않는다' }, { type: 'slides' }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [{ type: 'text', text: '   ' }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [{ type: 'ui', spec: '{"not":"a list"}' }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [{ type: 'metrics', items: [{ label: 'x', value: '1', tone: 'red' }] }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: Array.from({ length: REPORTS.perCall + 1 }, () => ({ type: 'text', text: 'x' })) }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [] }), { code: 'INVALID_INPUT' });
  assert.equal((await r.reports.read(r.entry.id, 'report-1')).blocks.length, 4);
  // A report has room for so many blocks.
  for (let at = 0; at < 3; at++) await r.block({ blocks: Array.from({ length: 12 }, (_, index) => ({ type: 'text', text: `줄 ${at}-${index}` })) });
  // Blocks that do not fit open the next report of the task instead of being refused.
  assert.equal((await r.block({ blocks: [{ type: 'text', text: '넘침' }] })).new_report, true);
});

test('a runner on no task has no report; one moved to another task starts a new report', async t => {
  const r = await rig(t);
  await assert.rejects(r.block({ blocks: [{ type: 'text', text: '어디에도' }] }, { ...r.runner, chatId: 'run-2' }), { code: 'NO_TASK' });
  await assert.rejects(r.block({ blocks: [{ type: 'text', text: '남의 것' }] }, { ...r.runner, chatId: 'nobody' }), { code: 'FORBIDDEN' });
  await r.block({ blocks: [{ type: 'text', text: '첫 작업' }] });
  await r.store.mutate(r.entry.id, ledger => { ledger.runners[0].taskId = 'task-bbbb'; });
  assert.equal((await r.block({ blocks: [{ type: 'text', text: '둘째 작업' }] })).report, 'report-2');
  assert.deepEqual((await r.store.ledger(r.entry.id)).tasks.map(task => task.reportIds), [['report-1'], ['report-2']]);
});

test('a picture is copied into the report and served from there; nothing outside the working folder is', async t => {
  const r = await rig(t);
  await fs.writeFile(path.join(r.repo, 'shot.png'), PNG); await fs.writeFile(path.join(r.outside, 'secret.png'), PNG); await fs.writeFile(path.join(r.repo, 'notes.txt'), 'text');
  await fs.symlink(path.join(r.outside, 'secret.png'), path.join(r.repo, 'link.png'));
  const made = await r.block({ blocks: [{ type: 'media', path: 'shot.png', alt: '고친 화면' }, { type: 'media', url: 'https://example.com/a/clip.webm?x=1' }] });
  const report = await r.reports.read(r.entry.id, made.report), [copy, remote] = report.blocks;
  assert.deepEqual([copy.kind, copy.name, copy.alt, /^[a-f0-9]{12}\.png$/.test(copy.asset)], ['image', 'shot.png', '고친 화면', true]);
  assert.deepEqual(remote, { type: 'media', kind: 'video', url: 'https://example.com/a/clip.webm?x=1' });
  await fs.rm(path.join(r.repo, 'shot.png')); // the source is gone (a worktree removed, a temporary folder cleaned): the report still has it
  const served = await r.reports.media(r.entry.id, made.report, copy.asset);
  try { assert.deepEqual([served.type, served.size, (await served.handle.readFile()).equals(PNG)], ['image/png', PNG.length, true]); } finally { await served.handle.close(); }
  for (const bad of ['../outside/secret.png', path.join(r.outside, 'secret.png'), 'link.png']) await assert.rejects(r.block({ blocks: [{ type: 'media', path: bad }] }), error => ['INVALID_INPUT', 'NOT_FOUND'].includes(error.code) || /escape|ELOOP/.test(error.message), bad);
  await assert.rejects(r.block({ blocks: [{ type: 'media', path: 'notes.txt' }] }), { code: 'UNSUPPORTED_MEDIA' });
  await assert.rejects(r.block({ blocks: [{ type: 'media', path: 'missing.png' }] }), { code: 'NOT_FOUND' });
  await assert.rejects(r.block({ blocks: [{ type: 'media', url: 'http://example.com/a.png' }] }), { code: 'INVALID_INPUT' });
  await fs.writeFile(path.join(r.repo, 'ok.png'), PNG);
  await assert.rejects(r.block({ blocks: [{ type: 'media', path: 'ok.png' }, { type: 'media', path: 'missing.png' }] }), { code: 'NOT_FOUND' });
  assert.deepEqual(await r.assets(made.report), [copy.asset], 'a call that fails leaves no file behind');
  // Only what a block of the report names is served, by the name ADE gave it.
  for (const bad of ['../report.json', 'report.json', '../../ledger.json', 'aaaaaaaaaaaa.png', `${copy.asset}/..`, '']) await assert.rejects(r.reports.media(r.entry.id, made.report, bad), { code: 'NOT_FOUND' }, bad);
  await assert.rejects(r.reports.media(r.entry.id, '../..', copy.asset), { code: 'NOT_FOUND' });
  await assert.rejects(r.reports.read(r.entry.id, 'report-9'), { code: 'NOT_FOUND' });
  // A remote device cannot reach /orch-media: it gets the same file through `orch/media`, read the way `chat/media` reads (remote-media.js).
  const remoteMedia = createRemoteMedia(), route = createOrchRoutes({ store: r.store, reports: r.reports, host: { media: (opened, input) => remoteMedia.read(opened, input) } });
  const whole = await route('orch/media', { id: r.entry.id, report: made.report, asset: copy.asset }, DEVICE);
  assert.deepEqual([whole.type, whole.size, Buffer.from(whole.data, 'base64').equals(PNG)], ['image/png', PNG.length, true]);
  assert.deepEqual(Object.keys(await route('orch/media', { id: r.entry.id, report: made.report, asset: copy.asset, info: true }, DEVICE)).sort(), ['size', 'type', 'version']);
  for (const bad of ['../report.json', 'aaaaaaaaaaaa.png']) await assert.rejects(route('orch/media', { id: r.entry.id, report: made.report, asset: bad }, DEVICE), { code: 'NOT_FOUND' }, bad);
  await assert.rejects(route('orch/media', { id: r.entry.id, report: made.report, asset: copy.asset }, 'example'), { code: 'FORBIDDEN' });
});

test('a diff is read when the block is made and kept: from Git, between commits, or from two texts', async t => {
  const r = await rig(t);
  await fs.writeFile(path.join(r.repo, 'src/a.txt'), 'one\ntwo\n'); await fs.writeFile(path.join(r.repo, 'src/new.txt'), 'fresh\n');
  const made = await r.block({ blocks: [{ type: 'diff', path: 'src/a.txt' }, { type: 'diff', path: path.join(r.repo, 'src/new.txt') }, { type: 'diff', path: 'config.yml', before: 'a: 1\n', after: 'a: 2\n' }] });
  const report = await r.reports.read(r.entry.id, made.report), sides = async block => [(await r.reports.text(r.entry.id, made.report, block.original)).text, (await r.reports.text(r.entry.id, made.report, block.modified)).text];
  assert.deepEqual(report.blocks.map(block => block.path), ['src/a.txt', 'src/new.txt', 'config.yml']);
  assert.deepEqual(await sides(report.blocks[0]), ['one\n', 'one\ntwo\n'], 'the commit against the file as it is on disk');
  assert.deepEqual(report.blocks.map(block => [block.added, block.removed]), [[1, 0], [1, 0], [1, 1]], 'the lines are counted when the texts are read');
  assert.deepEqual([lineCounts('gap: 4px;\ncolor: red;\n', 'gap: 8px;\ncolor: red;\nalign-items: center;\n'), lineCounts('', 'a\nb\n'), lineCounts('a\nb\nc\n', 'a\nc\n'), lineCounts('x', 'x')],
    [{ added: 2, removed: 1 }, { added: 2, removed: 0 }, { added: 0, removed: 1 }, { added: 0, removed: 0 }]);
  assert.deepEqual(await sides(report.blocks[1]), ['', 'fresh\n'], 'a file the commit does not have was added');
  assert.deepEqual(await sides(report.blocks[2]), ['a: 1\n', 'a: 2\n']);
  await r.git('add', '.'); await r.git('commit', '-q', '-m', 'second');
  await assert.rejects(r.block({ blocks: [{ type: 'diff', path: 'src/a.txt' }] }), { code: 'NO_CHANGE' }, 'committed: nothing differs from HEAD any more');
  const later = await r.block({ blocks: [{ type: 'diff', path: 'src/a.txt', base: 'HEAD~1', head: 'HEAD' }] });
  assert.deepEqual(await sides((await r.reports.read(r.entry.id, later.report)).blocks.at(-1)), ['one\n', 'one\ntwo\n']);
  assert.deepEqual(await sides(report.blocks[0]), ['one\n', 'one\ntwo\n'], 'what was published does not move with the repository');
  await assert.rejects(r.block({ blocks: [{ type: 'diff', path: 'src/a.txt', base: '--output=/tmp/x' }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [{ type: 'diff', path: 'src/a.txt', base: 'no-such-branch' }] }), { code: 'NOT_FOUND' });
  await assert.rejects(r.block({ blocks: [{ type: 'diff', path: '../outside/x.txt' }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [{ type: 'diff', path: 'bin', before: 'a\0b', after: 'c' }] }), { code: 'UNSUPPORTED_MEDIA' });
  await assert.rejects(r.block({ blocks: [{ type: 'diff', path: 'big', before: 'x'.repeat(REPORTS.diffBytes + 1), after: '' }] }), { code: 'INVALID_INPUT' });
  // A diff's sides are text of that report only; a picture is not read as text.
  await fs.writeFile(path.join(r.repo, 'p.png'), PNG);
  const picture = (await r.reports.read(r.entry.id, (await r.block({ blocks: [{ type: 'media', path: 'p.png' }] })).report)).blocks.at(-1);
  await assert.rejects(r.reports.text(r.entry.id, made.report, picture.asset), { code: 'NOT_FOUND' });
  await assert.rejects(r.reports.text(r.entry.id, made.report, '../report.json'), { code: 'NOT_FOUND' });
});

test('an app block shows an app of this computer, never ADE itself, through a page that frames nothing else', async t => {
  const r = await rig(t);
  const made = await r.block({ blocks: [{ type: 'app', url: ' http://localhost:5173/login?next=%2F ', title: '로그인 화면' }] });
  assert.deepEqual((await r.reports.read(r.entry.id, made.report)).blocks[0], { type: 'app', url: 'http://localhost:5173/login?next=%2F', title: '로그인 화면' });
  for (const bad of ['https://localhost:5173/', 'http://example.com/', 'http://192.168.0.2:3000/', 'http://localhost.example.com:3000/', 'http://user:pw@localhost:3000/', 'http://[::1]:3000/', 'file:///etc/passwd', 'javascript:alert(1)', 'localhost:3000', ''])
    await assert.rejects(r.block({ blocks: [{ type: 'app', url: bad }] }), { code: 'INVALID_INPUT' }, bad);
  await assert.rejects(r.block({ blocks: [{ type: 'app', url: 'http://127.0.0.1:4000/api' }] }), { code: 'FORBIDDEN' }, 'ADE\'s own port');
  assert.equal(appUrl('http://127.0.0.1/', []), 'http://127.0.0.1/');
  assert.throws(() => appUrl('http://127.0.0.1/', [80]), { code: 'FORBIDDEN' });
  const page = appFrameHtml('http://localhost:5173/?q="><script>alert(1)</script>');
  assert.ok(!page.includes('<script>') && page.includes('credentialless') && /sandbox="[^"]*"/.test(page) && !/allow-top-navigation|allow-popups/.test(page), 'no script of ours, the address escaped, the app in a fresh context that cannot leave its frame');
  assert.equal(appFrameCsp('http://localhost:5173/a/b'), "default-src 'none'; frame-src http://localhost:5173; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
  // The local server serves that page and the pictures to its own window only, and checks the address again.
  const server = await fs.readFile(new URL('../apps/local-server/src/index.js', import.meta.url), 'utf8');
  assert.match(server, /url\.pathname === '\/orch-app-frame\.html' && request\.method === 'GET'\) \{[^}]*if \(!authenticated\(request\)\)[^}]*\n\s*const app = appUrl\(url\.searchParams\.get\('url'\), adePorts\(\)\);/);
  assert.match(server, /url\.pathname === '\/orch-media'[^}]*\{[^}]*if \(!authenticated\(request\)\)/);
});

test('an orchestrator publishes on a task, with files from the runner it names; replacing a report drops what it no longer shows', async t => {
  const r = await rig(t);
  await fs.writeFile(path.join(r.repo, 'shot.png'), PNG);
  await assert.rejects(r.publish({ title: '결과', blocks: [{ type: 'text', text: 'x' }] }), { code: 'INVALID_INPUT' }, 'a report belongs to a task');
  await assert.rejects(r.publish({ task_id: 'zzzz', title: '결과', blocks: [{ type: 'text', text: 'x' }] }), { code: 'NOT_FOUND' });
  await assert.rejects(r.publish({ task_id: 'task-a', title: '결과', blocks: [{ type: 'media', path: path.join(r.repo, 'shot.png') }] }), error => error.code === 'INVALID_INPUT' && /name the runner/.test(error.message), 'its own folder is not a project');
  const made = await r.publish({ task_id: 'task-a', title: '로그인 결과', blocks: [{ type: 'media', path: 'shot.png', runner: 'run-1' }, { type: 'text', text: '요약입니다.' }] });
  assert.deepEqual([made.task, made.blocks], ['task-aaaa', 2]);
  const first = await r.reports.read(r.entry.id, made.report);
  assert.deepEqual([first.by, first.blocks[0].kind], [{ kind: 'orchestrator' }, 'image']);
  const again = await r.publish({ task_id: 'task-a', title: '로그인 결과 (고침)', report: made.report, blocks: [{ type: 'text', text: '다시 씁니다.' }] });
  assert.equal(again.report, made.report);
  assert.deepEqual(await r.assets(made.report), [], 'the picture the report no longer shows is gone');
  const ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(ledger.reports.map(item => [item.title, item.blocks, item.createdAt === first.createdAt]), [['로그인 결과 (고침)', 1, true]]);
  // The orchestrator reads its reports back with the tasks, and the board gets one line per report.
  const board = createLedger({ store: r.store, host: { runners: async () => [], changed: () => {} } });
  assert.deepEqual((await board.view(r.entry.id)).tasks.map(task => task.reports), [[{ id: made.report, title: '로그인 결과 (고침)', by: 'you', blocks: 1 }], undefined]);
  assert.deepEqual((await board.board(r.entry.id)).reports.map(item => item.id), [made.report]);
  // A report goes with its task.
  await r.store.mutate(r.entry.id, draft => { draft.tasks = draft.tasks.filter(task => task.id !== 'task-aaaa'); });
  const other = await r.publish({ task_id: 'task-b', title: '문서 결과', blocks: [{ type: 'text', text: '끝' }] });
  assert.deepEqual((await r.store.ledger(r.entry.id)).reports.map(item => item.id), [other.report]);
  await assert.rejects(fs.stat(path.join(r.store.reportsDir(r.entry.id), made.report)), { code: 'ENOENT' });
});

test('a report is drawn with the chat\'s own parts, and its clicks are answered by the screen in front', async () => {
  const read = file => fs.readFile(new URL(file, import.meta.url), 'utf8');
  const blocks = await read('../apps/web/src/orchestration/ReportBlocks.tsx'), frame = await read('../apps/web/src/orchestration/AppFrame.tsx'), chips = await read('../apps/web/src/orchestration/chips.ts');
  const view = await read('../apps/web/src/orchestration/OrchestrationView.tsx'), workspace = await read('../apps/web/src/Workspace.tsx'), markdown = await read('../apps/web/src/Markdown.tsx'), media = await read('../apps/web/src/ChatMedia.tsx'), fileOpen = await read('../apps/web/src/file-open.ts');
  for (const part of ['<Markdown ', '<ChatMedia ', '<UiSpecView ', '<UiFrame ', '<DiffView ', '<AppFrame ']) assert.ok(blocks.includes(part), `${part} is reused, not copied`);
  assert.match(blocks, /\/orch-media\?/); assert.match(media, /chat\.mediaUrl\?\.\(media\.src\) \?\?/, 'a picture kept with a report is read from the report');
  assert.match(markdown, /chatId=\{ui\.sendTo \?\? ui\.chatId\}/, 'what a form in a report sends goes to the orchestrator, not to the runner that wrote it');
  // The app frame: only where the browser can keep ADE's session away from the app, and never on a remote device.
  assert.match(frame, /!isRemote && 'credentialless' in HTMLIFrameElement\.prototype/);
  assert.match(frame, /src=\{`\/orch-app-frame\.html\?\$\{new URLSearchParams\(\{ url \}\)\}`\}/);
  assert.ok(!/allow-top-navigation|allow-popups/.test(frame));
  // One implementation of the chips for a project's tabs and for the orchestration screen; each answers only while it is in front.
  assert.match(workspace, /useLinkChips\(\(\) => refs\.active\.current, pick\);/); assert.ok(!workspace.includes("addEventListener('ade:link'"));
  assert.match(view, /useLinkChips\(\(\) => front\.current\.active, pick\);/); assert.match(view, /useFileChips\(\(\) => front\.current\.active,/);
  assert.match(chips, /if \(!live\.current\.isActive\(\) \|\| typeof uri !== 'string'\) return;/);
  // One menu for a file chip (file-open.ts), and the same click on both: it asks (an HTML page offers the browser). No screen may skip it.
  assert.match(chips, /openFileTarget\(\{ target, resolved, pick,\r?\n/); assert.ok(!/\bdirect\b|\.menu\b|shiftKey/.test(chips + workspace + fileOpen + markdown), 'no screen opens a chip without asking'); assert.match(workspace, /await openFileTarget\(\{ target, resolved, pick, editors,/);
  assert.ok(!/byLastUsed|ideIcon/.test(chips + workspace), 'the menu is not built twice');
});

test('the orchestrator can discover task reports and read their full text in bounded pages', async t => {
  const r = await rig(t);
  const draft = '초안\n' + 'a'.repeat(REPORTS.text - 3);
  await r.block({ blocks: [
    { type: 'text', text: draft, fold: '초안' },
    { type: 'html', html: '<b>preview</b>' },
    { type: 'text', text: '두 번째 초안' }
  ] });
  const read = (caller, args) => callTool(caller, 'report_read', args).then(answer => answer.value);
  const { reports } = await read(r.orch, { task_id: 'task-aaaa' });
  assert.deepEqual(reports.map(report => report.id), ['report-1']);
  const page = await read(r.orch, { report: reports[0].id });
  assert.deepEqual(page.blocks, [{ number: 1, type: 'text', text: draft }, { number: 2, type: 'html', characters: 14 }]);
  assert.equal(page.total_blocks, 3);
  assert.equal(page.next_after_block, 2);
  assert.deepEqual((await read(r.orch, { report: 'report-1', after_block: 2 })).blocks, [{ number: 3, type: 'text', text: '두 번째 초안' }]);
  await assert.rejects(read(r.runner, { report: 'report-1' }), { code: 'FORBIDDEN' });
  const other = await r.store.create({ title: '다른 오케스트레이터', agent: 'claude' });
  await assert.rejects(read({ ...r.orch, orch: other.id, chatId: other.chatId }, { report: 'report-1' }), { code: 'NOT_FOUND' });
});

test('report_read lists every report without arguments and outlines blocks that are not text', async t => {
  const r = await rig(t);
  await fs.writeFile(path.join(r.repo, 'src/a.txt'), 'two\n');
  await r.block({ blocks: [
    { type: 'text', text: '메시지 초안' },
    { type: 'diff', path: 'src/a.txt' },
    { type: 'metrics', items: [{ label: '테스트', value: 12 }] },
    { type: 'app', url: 'http://localhost:5173/', title: '미리보기' },
    { type: 'media', url: 'https://example.com/a.png', alt: '화면' }
  ] });
  const read = args => callTool(r.orch, 'report_read', args).then(answer => answer.value);
  const { reports } = await read({});
  assert.deepEqual(reports.map(item => [item.id, item.task, item.blocks]), [['report-1', 'task-aaaa', 5]]);
  assert.ok(reports[0].task_title && reports[0].title);
  assert.deepEqual((await read({ task_id: 'task-aaaa' })).reports, reports);
  const page = await read({ report: 'report-1' });
  assert.equal(page.next_after_block, undefined);
  assert.deepEqual(page.blocks, [
    { number: 1, type: 'text', text: '메시지 초안' },
    { number: 2, type: 'diff', path: 'src/a.txt', added: 1, removed: 1 },
    { number: 3, type: 'metrics', items: [{ label: '테스트', value: '12' }] },
    { number: 4, type: 'app', url: 'http://localhost:5173/', title: '미리보기' },
    { number: 5, type: 'media', kind: 'image', url: 'https://example.com/a.png', alt: '화면' }
  ]);
  await assert.rejects(read({ after_block: 1 }), { code: 'INVALID_INPUT' });
  await assert.rejects(read({ report: 'report-1', task_id: 'task-aaaa' }), { code: 'INVALID_INPUT' });
  await assert.rejects(read({ report: 'nope-nope' }), { code: 'NOT_FOUND' });
});

test('a report leads with its conclusion: a one-line verdict, long text behind a fold, and a link block', async t => {
  const r = await rig(t);
  const made = await r.block({ title: '캐시 실험', verdict: '앞부분을 고정하면 적중이 56%에서 94%로 올라요', blocks: [
    { type: 'text', text: '결론입니다.' }, { type: 'text', text: '과정 '.repeat(600), fold: '과정' }, { type: 'text', text: '더 있는 과정', fold: '과정' }, { type: 'link', label: '실험 기록', url: 'https://example.com/log' }] });
  const report = await r.reports.read(r.entry.id, made.report);
  assert.deepEqual(report.blocks.map(block => [block.type, block.fold ?? '']), [['text', ''], ['text', '과정'], ['text', '과정'], ['link', '']]);
  const head = (await r.store.ledger(r.entry.id)).reports.find(item => item.id === made.report);
  assert.equal(head.verdict, '앞부분을 고정하면 적중이 56%에서 94%로 올라요');
  // A long text that is not folded is refused: it would bury the conclusion; the same text behind a fold is kept.
  await assert.rejects(r.block({ blocks: [{ type: 'text', text: '길다 '.repeat(800) }] }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.block({ blocks: [{ type: 'link', label: '나쁜 주소', url: 'javascript:alert(1)' }] }), { code: 'INVALID_INPUT' });
  // Without a verdict, the first sentence of the first text is the one line.
  const second = await r.reports.read(r.entry.id, made.report);
  assert.ok(second.title);
});
test('a full report is not a dead end: the next blocks open another report of the same task, and new_report opens one on purpose', async t => {
  const r = await rig(t);
  for (let at = 0; at < 4; at++) await r.block({ blocks: Array.from({ length: 10 }, (_, index) => ({ type: 'text', text: `줄 ${at}-${index}` })) });
  const first = (await r.store.ledger(r.entry.id)).runners[0].reportId;
  assert.equal((await r.reports.read(r.entry.id, first)).blocks.length, REPORTS.blocks);
  // Seen: a runner refused here three times showed its pictures in its chat only. Now the blocks go on in a second report, numbered from 1.
  await fs.writeFile(path.join(r.repo, 'render.png'), PNG);
  const more = await r.block({ blocks: [{ type: 'text', text: '컨셉 3안 렌더' }, { type: 'media', path: 'render.png', alt: '렌더' }] });
  assert.notEqual(more.report, first);
  assert.deepEqual([more.blocks, more.added, more.new_report], [2, '1-2', true]);
  assert.match(more.note, /had no room[\s\S]*numbered from 1[\s\S]*"evidence"/);
  let ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual(ledger.tasks[0].reportIds, [first, more.report]);
  assert.equal(ledger.runners[0].reportId, more.report);
  assert.match(ledger.reports.find(item => item.id === more.report).title, /\(2\)$/);
  assert.equal((await r.reports.read(r.entry.id, first)).blocks.length, REPORTS.blocks, 'the full report is untouched');
  // The next call goes on in the new one.
  assert.deepEqual([(await r.block({ blocks: [{ type: 'text', text: '이어서' }] })).report, (await r.reports.read(r.entry.id, more.report)).blocks.length], [more.report, 3]);
  // On purpose: a new round gets its own report, with the title given.
  const round = await r.block({ new_report: true, title: '2차 시안', blocks: [{ type: 'text', text: '새 라운드' }] });
  ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([round.new_report, round.blocks, ledger.reports.find(item => item.id === round.report).title, ledger.tasks[0].reportIds.length], [true, 1, '2차 시안', 3]);
  await assert.rejects(r.block({ new_report: 'yes', blocks: [{ type: 'text', text: 'x' }] }), { code: 'INVALID_INPUT' });
  // The pictures of the task's reports, newest report first, by block number.
  assert.deepEqual((await r.reports.pictures(r.entry.id, 'task-aaaa')).map(item => [item.report, item.blocks]), [[more.report, [2]]]);
  assert.deepEqual(await r.reports.pictures(r.entry.id, 'task-bbbb'), []);
});

test('pictures a runner showed only in its chat go into its report, and onto the decision that waits without evidence', async t => {
  const r = await rig(t), fence = (src, alt) => ['```ade-media', JSON.stringify({ type: 'image', src, alt }), '```'].join('\n');
  assert.deepEqual(chatShown(`렌더입니다.\n\n${fence('a.png', '평소')}\n\n![크리스마스](b.png)\n\n글 안의 ![x](c.png) 는 아니다\n${fence('http://x/y.png')}\n![웹](https://example.com/z.png)`),
    [{ path: 'a.png', alt: '평소' }, { path: 'b.png', alt: '크리스마스' }, { url: 'https://example.com/z.png', alt: '웹' }]);
  await fs.writeFile(path.join(r.repo, 'a.png'), PNG); await fs.writeFile(path.join(r.repo, 'b.png'), PNG); await fs.writeFile(path.join(r.outside, 'secret.png'), PNG);
  await r.block({ blocks: [{ type: 'text', text: '결론' }, { type: 'media', path: 'a.png' }] });
  await r.store.mutate(r.entry.id, ledger => {
    ledger.tasks[0].status = 'waiting'; ledger.tasks[0].blockedOn = { kind: 'user_decision', what: '컨셉 고르기', since: 1 };
    ledger.asks.push({ id: 'ask-1', kind: 'question', by: 'orchestrator', taskId: 'task-aaaa', question: '컨셉 고르기', options: [{ label: 'A' }, { label: 'B' }], extra: {}, state: 'open', at: 1 },
      { id: 'ask-2', kind: 'question', by: 'orchestrator', taskId: 'task-bbbb', question: '다른 일', options: [{ label: 'A' }, { label: 'B' }], state: 'open', at: 1 });
  });
  const runner = (await r.store.ledger(r.entry.id)).runners[0];
  // a.png is in the report already; the file outside the folder and the one that is gone are left out; b.png goes in.
  const moved = await r.reports.chatMedia(r.entry.id, runner, `${fence('a.png')}\n${fence(path.join(r.repo, 'b.png'), '크리스마스')}\n${fence(path.join(r.outside, 'secret.png'))}\n${fence('gone.png')}`);
  assert.deepEqual(moved, { report: 'report-1', blocks: [3] });
  const report = await r.reports.read(r.entry.id, 'report-1'), ledger = await r.store.ledger(r.entry.id);
  assert.deepEqual([report.blocks.length, report.blocks[2].type, report.blocks[2].name, report.blocks[2].alt], [3, 'media', 'b.png', '크리스마스']);
  assert.deepEqual(ledger.tasks[0].blockedOn.evidence, { report: 'report-1', blocks: [3] });
  assert.deepEqual([ledger.asks[0].evidence, ledger.asks[0].extra.evidence, ledger.asks[1].evidence], [{ report: 'report-1', blocks: [3] }, { report: 'report-1', blocks: [3] }, undefined]);
  // Shown again, or nothing to show: nothing changes. A decision that already names its evidence keeps it.
  assert.equal(await r.reports.chatMedia(r.entry.id, runner, fence('b.png')), null);
  assert.equal(await r.reports.chatMedia(r.entry.id, runner, '그림 없음'), null);
  assert.equal((await r.reports.read(r.entry.id, 'report-1')).blocks.length, 3);
});

test('a decision about pictures shows them: the card is refused with the block numbers to put in evidence', () => {
  const pictures = [{ report: 'f97a4fa0', title: '로비 컨셉 웹 이미지 레퍼런스', blocks: [3, 4, 5, 14, 23] }];
  // The card the user could not decide from (real case): one line that points at pictures, no evidence, no link.
  const seen = { decision: true, summary: '컨셉 3안 렌더와 웹 레퍼런스 21장을 보고 방향을 정해 주세요.', prose: '컨셉 3안 렌더와 웹 레퍼런스 21장을 보고 방향을 정해 주세요. 레퍼런스가 가장 풍부하고 4차안과 잘 맞음', reports: 3 };
  assert.match(cardGap({ ...seen, pictures }), /about pictures[\s\S]*"evidence"[\s\S]*report f97a4fa0 "로비 컨셉 웹 이미지 레퍼런스": blocks 3, 4, 5, 14, 23/);
  assert.equal(cardGap({ ...seen, pictures, evidence: { report: 'f97a4fa0', blocks: [3, 14, 23] } }), '');
  // Not a decision about pictures, or a task with none: nothing to show.
  assert.equal(cardGap({ ...seen, pictures: [] }), '');
  assert.equal(cardGap({ decision: true, summary: 'PR #12를 병합할까요?', prose: 'PR #12를 병합할까요? 시험은 통과했습니다', reports: 1, pictures }), '');
  assert.equal(cardGap({ decision: false, summary: '렌더를 올렸습니다', prose: '렌더를 올렸습니다', reports: 1, pictures }), '');
  // A card shows up to six blocks.
  assert.equal(RICH.evidence, 6);
  assert.deepEqual(evidence({ report: 'f97a4fa0', blocks: [3, 4, 5, 14, 15, 23] }).blocks.length, 6);
  assert.throws(() => evidence({ report: 'f97a4fa0', blocks: [1, 2, 3, 4, 5, 6, 7] }), { code: 'INVALID_INPUT' });
});
test('task_upsert and task_done refuse a decision about pictures that shows none, and take it with evidence', async t => {
  const r = await rig(t);
  await fs.writeFile(path.join(r.repo, 'a.png'), PNG);
  await r.block({ title: '컨셉 렌더', blocks: [{ type: 'text', text: '결론' }, { type: 'media', path: 'a.png' }, { type: 'media', path: 'a.png' }] });
  const call = (caller, name, args) => callTool(caller, name, args).then(answer => answer.value);
  const wait = { kind: 'user_decision', what: '로비 전체 컨셉 고르기', summary: '컨셉 3안 렌더와 웹 레퍼런스 21장을 보고 방향을 정해 주세요.', options: [{ label: 'A', description: '중세' }, { label: 'B', description: '판타지' }] };
  const refused = { code: 'INVALID_INPUT', message: /about pictures[\s\S]*report report-1 "컨셉 렌더": blocks 2, 3/ };
  await assert.rejects(call(r.orch, 'task_upsert', { task: 'task-aaaa', blocked_on: wait }), refused);
  await assert.rejects(call(r.runner, 'task_done', { summary: '렌더를 올림', blocked_on: wait }), refused);
  // A task with no picture, and a decision that is not about one, are asked as before.
  assert.equal((await call(r.orch, 'task_upsert', { task: 'task-bbbb', blocked_on: wait })).status, 'waiting');
  const shown = await call(r.orch, 'task_upsert', { task: 'task-aaaa', blocked_on: { ...wait, evidence: { report: 'report-1', blocks: [2, 3] } } });
  assert.equal(shown.status, 'waiting');
  assert.deepEqual((await r.store.ledger(r.entry.id)).tasks[0].blockedOn.evidence, { report: 'report-1', blocks: [2, 3] });
});
