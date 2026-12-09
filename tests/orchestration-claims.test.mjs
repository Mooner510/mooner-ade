// The claim table (docs/ORCHESTRATOR.md, "선점표"): runners say what they edit, across orchestrators; a claim on a place another runner holds is
// refused with who holds it; claims end with the task or the runner. A turn that changed files another runner holds, or files outside the
// orchestrator's projects, is told to the orchestrator and shown to the user as a card. What an ordinary chat changed lately is a weak claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CLAIMS, createClaims } from '../apps/local-server/src/orchestration/claims.js';
import { ASKS } from '../apps/local-server/src/orchestration/inbox.js';
import { toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { RUNNER_PROMPT, ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { isOrchEvent, orchNotice } from '../apps/web/src/orchestration/notify.ts';
import { orchRig } from './orchestration-helpers.mjs';

const start = async (r, orch, task, extra = {}) => { const made = await orch.call('runner_start', { project: r.allowed, task, ...extra }); return { id: made.runner, call: await r.runnerCall(orch, made.runner), chat: r.projectAt(r.allowed).chats.get(made.runner) }; };

test('a runner claims what it edits; what another holds is refused with its holder', async t => {
  const r = await orchRig(t);
  assert.deepEqual(toolsFor('runner').map(tool => tool.name).filter(name => /claim|release/.test(name)), ['claim', 'release']);
  assert.deepEqual(toolsFor('orchestrator').map(tool => tool.name).filter(name => name.startsWith('claims')), ['claims_list', 'claims_release']);
  for (const prompt of [RUNNER_PROMPT, ORCHESTRATOR_PROMPT]) assert.match(prompt, /claim/);
  await fs.writeFile(path.join(r.allowed, 'src', 'a.js'), '');
  const a = await start(r, r, '첫째'), b = await start(r, r, '둘째');

  await assert.rejects(a.call('claim', { paths: [] }), { code: 'INVALID_INPUT' });
  await assert.rejects(a.call('claim', { paths: ['../other/x.js'] }), { code: 'INVALID_INPUT' }, 'only inside its working folder');
  await assert.rejects(a.call('claim', { paths: [r.outside] }), { code: 'INVALID_INPUT' });
  await assert.rejects(a.call('claim', { paths: Array(CLAIMS.perCall + 1).fill('x') }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('claim', { paths: ['x'] }), { code: 'FORBIDDEN' }, 'an orchestrator edits nothing and claims nothing');

  const mine = await a.call('claim', { paths: ['src', 'README.md', path.join(r.allowed, 'docs/')], note: '로그인 화면' });
  assert.deepEqual(mine.claimed, ['src', 'README.md', 'docs']); assert.equal(mine.held, undefined);
  const table = (await r.call('claims_list')).claims;
  assert.deepEqual(table.map(item => [item.path, item.kind, item.yours, item.note]), [['src', 'dir', true, '로그인 화면'], ['README.md', 'file', true, '로그인 화면'], ['docs', 'dir', true, '로그인 화면']], 'a folder that exists or ends with a slash is a folder');
  assert.match(table[0].by, /^runner "첫째" of orchestrator "오케"$/);
  assert.deepEqual((await a.call('claim', { paths: ['src/a.js', 'src'] })).claimed, ['src/a.js', 'src'], 'what an own claim covers is granted without a second line');
  assert.equal((await r.call('claims_list')).claims.length, 3);

  // Another runner: the file inside the held folder, the folder around a held file, and a free one.
  const theirs = await b.call('claim', { paths: ['src/a.js', '.', 'test/x.js'] });
  assert.deepEqual(theirs.claimed, ['test/x.js']);
  assert.deepEqual(theirs.held.map(item => [item.path, item.theirs, item.chat, item.note]), [['src/a.js', 'src', a.id, '로그인 화면'], ['.', 'src', a.id, '로그인 화면']]);
  assert.match(theirs.held[0].by, /runner "첫째"/);
  assert.match(theirs.note, /do not edit it/);
  const overview = await r.call('overview');
  assert.deepEqual(overview.runners.map(item => item.claims), [3, 1], 'the orchestrator sees how much each holds');

  // Releasing: by path, then everything; an orchestrator only for its own runners.
  assert.deepEqual(await a.call('release', { paths: ['README.md', 'nothing-of-mine'] }), { released: 1 });
  assert.deepEqual((await b.call('claim', { paths: ['README.md'] })).claimed, ['README.md']);
  await assert.rejects(r.call('claims_release', {}), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('claims_release', { runner: 'nobody-here' }), { code: 'NOT_FOUND' });
  assert.deepEqual(await r.call('claims_release', { runner: b.id.slice(0, 8) }), { released: 2 });
  assert.deepEqual(await a.call('release'), { released: 2 });
  assert.deepEqual((await r.call('claims_list')).claims, []);

  // The table outlives the server: what is on disk is read by the next one.
  await a.call('claim', { paths: ['src'] });
  const saved = JSON.parse(await fs.readFile(path.join(r.data, 'orchestration', 'claims.json'), 'utf8'));
  assert.deepEqual([saved.length, saved[0].folder, saved[0].path, saved[0].runnerId], [1, r.allowed, 'src', a.id]);
  const again = createClaims({ root: path.join(r.data, 'orchestration'), store: r.store, host: { changed() {}, chat: r.chatAt, member: () => null } });
  assert.equal(await again.count(r.entry.id, a.id), 1);
  await r.store.mutate(r.entry.id, ledger => { ledger.runners.find(item => item.id === a.id).state = 'archived'; });
  await again.recover();
  assert.equal(await again.count(r.entry.id, a.id), 0, 'a retired runner\'s claims do not come back');
});

test('claims are shared by every orchestrator, and each releases only its own', async t => {
  const r = await orchRig(t), second = await r.orchestrator('둘째 오케');
  const a = await start(r, r, '첫째'), b = await start(r, second, '남의 러너');
  await a.call('claim', { paths: ['src'] });
  const refused = await b.call('claim', { paths: ['src/deep/file.ts'] });
  assert.deepEqual(refused.claimed, []);
  assert.match(refused.held[0].by, /runner "첫째" of orchestrator "오케"/);
  const seen = (await second.call('claims_list')).claims;
  assert.deepEqual(seen.map(item => [item.path, item.yours]), [['src', false]]);
  await assert.rejects(second.call('claims_release', { claim: seen[0].id }), { code: 'NOT_FOUND' }, 'not its runner\'s');
  // A runner in its own worktree shares nothing: the same relative path is another file.
  const tree = path.join(r.data, 'p-allowed', 'worktrees', 'chat-x');
  await fs.mkdir(tree, { recursive: true });
  b.chat.cwd = tree;
  assert.deepEqual((await b.call('claim', { paths: ['src'] })).claimed, ['src']);
  const board = await r.ledger.board(r.entry.id);
  assert.deepEqual(board.claims.map(item => [item.folder, item.path, item.mine, item.runner]), [[r.allowed, 'src', true, '첫째']], 'the board shows what lies in its projects');
  // The user releases one in the window, but only one the board shows.
  const real = await fs.realpath(tree), other = (await r.ledger.board(second.entry.id)).claims.find(item => item.folder === real);
  await assert.rejects(r.route('orch/claim/release', { id: r.entry.id, claim: other.id }), { code: 'NOT_FOUND' });
  await r.route('orch/claim/release', { id: r.entry.id, claim: board.claims[0].id });
  assert.equal(await r.claims.count(r.entry.id, a.id), 0);
  // The orchestrator is deleted: its runners' claims go with it.
  assert.equal(await r.claims.count(second.entry.id, b.id), 1);
  await r.route('orch/delete', { id: second.entry.id });
  assert.deepEqual((await r.call('claims_list')).claims, []);
});

test('claims end with the task or the runner', async t => {
  const r = await orchRig(t), a = await start(r, r, '첫째'), b = await start(r, r, '둘째'), c = await start(r, r, '셋째');
  await a.call('claim', { paths: ['a'] }); await b.call('claim', { paths: ['b'] }); await c.call('claim', { paths: ['c'] });
  await a.call('task_done', { check: [], status: 'blocked', summary: '키가 필요합니다' });
  assert.equal(await r.claims.count(r.entry.id, a.id), 1, 'blocked: it goes on later and keeps its place');
  await a.call('task_done', { check: [], summary: '끝' });
  assert.equal(await r.claims.count(r.entry.id, a.id), 0);
  await b.call('task_done', { check: [], status: 'failed', summary: '안 됨' });
  assert.equal(await r.claims.count(r.entry.id, b.id), 0);
  await r.call('runner_close', { runner: c.id });
  assert.equal(await r.claims.count(r.entry.id, c.id), 0, 'a parked runner edits nothing');
});

test('a turn that changed another runner\'s files or files outside the projects is told and shown', async t => {
  const r = await orchRig(t), a = await start(r, r, '첫째'), b = await start(r, r, '둘째');
  await a.call('claim', { paths: ['src'] });
  const turn = (who, top, files) => { r.claims.onChatEvent('p-allowed', who.id, { kind: 'turn_changes', top, files: files.map(file => ({ path: file })) }); return r.settled(); };

  await turn(a, r.allowed, ['src/a.js']);
  await turn(b, r.allowed, ['test/b.js']);
  assert.equal(await r.inbox.count(r.entry.id), 0, 'its own claim, and a file nobody holds: nothing to say');

  await turn(b, r.allowed, ['src/a.js', 'src/b.js', 'test/b.js']);
  await r.until(() => r.changes.flat().some(item => item.reason === 'claimed'));
  let cards = (await r.inbox.list(r.entry.id)).asks;
  assert.deepEqual(cards.map(item => [item.kind, item.from.id, item.notice]), [['notice', b.id, { type: 'claimed', folder: r.allowed, files: ['src/a.js', 'src/b.js'], count: 2, holder: '첫째' }]]);
  const event = r.changes.flat().find(item => item.reason === 'claimed');
  assert.ok(isOrchEvent(event)); assert.deepEqual([event.kind, event.runner], ['needs', '둘째']);
  assert.match(orchNotice(event).body, /둘째/);
  await r.fire();
  const notice = r.chat.sent.at(-1);
  assert.equal(notice.by, 'ade');
  assert.match(notice.text, /"둘째" changed 2 files that runner "첫째" of orchestrator "오케" holds a claim on \(src\/a\.js, src\/b\.js\)\. The user was told\./);
  // The same thing again adds to the open card instead of making another.
  await turn(b, r.allowed, ['src/c.js']);
  await r.until(async () => (await r.inbox.list(r.entry.id)).asks[0]?.notice.count === 3);
  cards = (await r.inbox.list(r.entry.id)).asks;
  assert.deepEqual([cards.length, cards[0].notice.files, cards[0].notice.count], [1, ['src/a.js', 'src/b.js', 'src/c.js'], 3]);
  // A notice is read and closed: nothing is sent to the runner, and it cannot be answered.
  const before = b.chat.sent.length;
  await assert.rejects(r.route('orch/ask/answer', { id: r.entry.id, ask: cards[0].id, answer: ['x'] }), { code: 'INVALID_INPUT' });
  await r.route('orch/ask/dismiss', { id: r.entry.id, ask: cards[0].id });
  assert.equal(b.chat.sent.length, before);
  assert.equal(await r.inbox.count(r.entry.id), 0);
  assert.equal((await r.inbox.waiting(r.entry.id)).byRunner.size, 0, 'a runner does not wait for a notice');

  // Outside the projects (manual access: the dev folder's other project is not this orchestrator's).
  await turn(b, r.other, ['x.txt', 'y.txt']);
  await r.until(() => r.changes.flat().some(item => item.reason === 'outside'));
  cards = (await r.inbox.list(r.entry.id)).asks;
  assert.deepEqual(cards.map(item => item.notice), [{ type: 'outside', folder: r.other, files: ['x.txt', 'y.txt'], count: 2 }]);
  await r.fire();
  assert.match(r.chat.sent.at(-1).text, new RegExp(`changed 2 files in ${r.other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, which is outside your projects`));
  assert.equal(r.changes.flat().some(item => item.reason === 'outside'), true);
  // Its own extra folder and a folder inside a project are within reach.
  b.chat.settings.addDirs = [r.outside];
  await turn(b, r.outside, ['z.txt']); await turn(b, path.join(r.allowed, 'docs'), ['w.txt']);
  assert.equal((await r.inbox.list(r.entry.id)).asks.length, 1);
  // Only so many notices wait at once.
  for (let index = 0; index < ASKS.notices + 3; index++) await r.inbox.notify(r.entry.id, { by: b.id, notice: { type: 'outside', folder: path.join(r.root, `far-${index}`), files: ['f'], count: 1 } });
  assert.equal((await r.inbox.list(r.entry.id)).asks.length, ASKS.notices);
});

test('what an ordinary chat changed lately is a weak claim', async t => {
  const r = await orchRig(t), a = await start(r, r, '첫째'), project = r.projectAt(r.allowed);
  const plain = r.fakeChat(project, 'plain-chat', { agent: 'codex' });
  await plain.rename('결제 버그');
  r.claims.onChatEvent('p-allowed', 'plain-chat', { kind: 'turn_changes', top: r.allowed, files: [{ path: 'src/pay.js' }, { path: 'docs/pay.md' }] });
  r.tick(5 * 60_000);
  const got = await a.call('claim', { paths: ['src', 'README.md'] });
  assert.deepEqual(got.claimed, ['src', 'README.md'], 'it is granted: an ordinary chat holds nothing');
  assert.deepEqual(got.recent, [{ path: 'src', chat: '결제 버그', minutesAgo: 5 }]);
  assert.match(got.note, /look at the file's state/);
  assert.equal(await r.inbox.count(r.entry.id), 0, 'an ordinary chat is never reported');
  await a.call('release');
  r.tick(CLAIMS.weakMs);
  assert.equal((await a.call('claim', { paths: ['src'] })).recent, undefined, 'after a while it is forgotten');
});
