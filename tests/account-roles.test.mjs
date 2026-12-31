// Roles for accounts (account-roles.js): the user says which account does which kind of work, and a chat's agent hands it over through an MCP server of ADE's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession, seedChat } from '../apps/local-server/src/chat.js';
import { accountRoles, cleanHelper, createAccountRoles, HELPER_LIMIT, helperMeta, isRoleTool, MAX_ROLES, ROLES_SERVER, rolesPrompt, validAccountRoles } from '../apps/local-server/src/account-roles.js';
import { closedChats } from '../apps/local-server/src/closed-chats.js';
import { SETTINGS_LOCKED, validateAppState } from '../apps/local-server/src/ui-state.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (ready, what = () => 'did not settle') => { for (const end = performance.now() + 8000; performance.now() < end;) { if (await ready()) return; await wait(10); } assert.fail(what()); };
const temp = async (t, end) => { const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-roles-'))); t.after(async () => { await end?.(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }); return dir; };
const drawing = { id: 'r1', name: '이미지·리소스', work: '그림과 아이콘 만들기', agent: 'codex', account: 'g' };

test('the setting: nothing but known values, none until the user makes one, and no agent changes it', () => {
  assert.deepEqual([accountRoles(undefined), accountRoles('x')], [[], []]); const full = { ...drawing, model: 'gpt-5.5[1m]', effort: 'high', off: true };
  assert.equal(validAccountRoles([drawing, { ...full, id: 'r2' }]), true); assert.deepEqual(accountRoles([full]), [full]);
  for (const bad of [null, {}, [null], [{ ...drawing, id: '../x' }], [drawing, drawing], [{ ...drawing, name: '' }], [{ ...drawing, name: 'a\nb' }], [{ ...drawing, name: 'x'.repeat(41) }], [{ ...drawing, work: ' ' }], [{ ...drawing, work: 'x'.repeat(301) }], [{ ...drawing, agent: 'grok' }], [{ ...drawing, account: '' }], [{ ...drawing, account: 3 }],
    [{ ...drawing, model: 'a b' }], [{ ...drawing, effort: 'High' }], [{ ...drawing, off: 1 }], [{ ...drawing, extra: 1 }], Array.from({ length: MAX_ROLES + 1 }, (_, i) => ({ ...drawing, id: `r${i}` }))]) assert.equal(validAccountRoles(bad), false, JSON.stringify(bad)?.slice(0, 120));
  const state = settings => ({ version: 1, openProjects: [], activeProjectId: '', settings }); assert.deepEqual(validateAppState(state({ accountRoles: [drawing] })).settings, { accountRoles: [drawing] });
  assert.throws(() => validateAppState(state({ accountRoles: [{ ...drawing, agent: 'x' }] })), { code: 'INVALID_INPUT' }); assert.ok(SETTINGS_LOCKED.has('accountRoles'), 'who works on what is the user\'s to say');
});

test('what the agent is told stays inside what Claude Code reads of a server, however much is set', () => {
  const many = Array.from({ length: MAX_ROLES }, (_, i) => ({ ...drawing, id: `r${i}`, name: `역할 ${i} ${'이'.repeat(30)}`, work: '일'.repeat(300), label: 'someone@example.com', model: 'gpt-5.5-codex-very-long-name' }));
  const prompt = rolesPrompt(many); assert.ok(prompt.length <= 2048, String(prompt.length)); assert.ok(many.every(role => prompt.includes(`- ${role.name}`)));
  assert.match(rolesPrompt([{ ...drawing, label: 'me@x' }]), /- 이미지·리소스 \(Codex 'me@x'\): 그림과 아이콘 만들기\n/);
});

test('a helper takes over where and how the chat works, not what it knows', () => {
  const main = { id: 'm', agent: 'claude', cwd: '/r', meta: { worktreePath: '/r/w', addDirs: ['/x'], permissionMode: 'default', sandbox: 'read-only', sessionId: 's' }, state: { permissionMode: 'acceptEdits' } }, meta = helperMeta(main, { role: { ...drawing, model: 'gpt' }, auth: 'login' });
  assert.deepEqual([meta.agent, meta.account, meta.model, meta.effort, meta.permissionMode, meta.worktreePath, meta.addDirs, meta.sessionId, meta.sandbox, meta.rotation], ['codex', 'g', 'gpt', undefined, 'acceptEdits', '/r/w', ['/x'], undefined, undefined, false]);
  assert.deepEqual(meta.helper, { main: 'm', role: 'r1', name: '이미지·리소스' }); assert.equal(helperMeta({ ...main, agent: 'codex' }, { role: drawing }).sandbox, 'read-only', 'the same tool: the same sandbox');
  assert.equal(cleanHelper({ main: 'm' }), undefined); assert.equal(cleanHelper(null), undefined);
});

// ── with real chats ── the main one runs on Claude, its helpers on whom the roles name; both CLIs are stood in for.
const script = fileURLToPath(new URL('./fixtures/fake-two-tools.mjs', import.meta.url)), PEOPLE = { a: ['claude', '클로드'], g: ['codex', '지피티'], b: ['claude', '클로드 둘'] };
async function rig(t, { roles = [drawing], artifact = '', full = {}, mainAgent = 'claude', waitMs = 6000, lingerMs = 150, signedOut = [], tokens = [] } = {}) {
  const chats = new Map(), events = new Map(), env = { full: [] }; let work;
  const root = await temp(t, async () => { work?.close(); await Promise.all([...chats.values()].map(chat => chat.close())); }), directory = path.join(root, 'data'), cwd = path.join(root, 'work'), logFile = path.join(root, 'log.jsonl'); await mkdir(directory); await mkdir(cwd); await writeFile(logFile, '');
  const find = (agent, id) => PEOPLE[id]?.[0] === agent ? { id, label: PEOPLE[id][1], kind: tokens.includes(id) ? 'token' : agent === 'codex' ? 'codex-login' : 'claude-login', ...(signedOut.includes(id) && { signedOut: true }) } : undefined;
  const open = async (id, agent) => {
    const list = events.get(id) ?? events.set(id, []).get(id);
    const chat = await openChatSession({ directory, id, projectId: 'p', cwd, agent, defaults: { account: agent === 'codex' ? 'g' : 'a' }, executable: process.execPath, executableArgs: [script, agent], readUsage: async () => ({ windows: [] }), onEvent: event => list.push(event), onState: state => work.onState('p', id, state), roles: context => work.server(context, {}),
      accounts: { get: account => find(agent, account), legacyId: () => 'a', authOf: () => 'login', keyId: () => null, identity: () => null, prepare: async account => agent === 'codex' ? { codexHome: path.join(root, account) } : {} },
      env: account => ({ FAKE_ACCOUNT: account ?? '', FAKE_LOG: logFile, FAKE_HOLD: path.join(root, 'go'), FAKE_FULL: env.full.join(), FAKE_BROKEN: (env.broken ?? []).join(), FAKE_ENDED: (env.ended ?? []).join(), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }) });
    chats.set(id, chat); return chat;
  };
  work = createAccountRoles({ roles: () => roles, artifactAccount: () => artifact, find, room: async (agent, id) => full[id] ?? null, waitMs, settleMs: 40, retryMs: 60, lingerMs,
    host: { main: (_, id) => chats.get(id) ?? null, open: (_, id) => chats.get(id) ?? null, owns: self => self.key === 'mine', async seed(_, main, id, meta) { await seedChat({ directory, id, events: [], meta }); return open(id, meta.agent); }, reopen: (_, main, side) => open(side.id, side.agent), async close(_, id) { await chats.get(id)?.close(); chats.delete(id); await rm(path.join(directory, 'chat', id, 'events.jsonl'), { force: true }); } } });
  await work.start({ linkFile: path.join(root, 'link.json') });
  const main = await open('main', mainAgent), link = work.server({ agent: mainAgent, account: main.accountId() }, {})?.http ?? JSON.parse(await readFile(path.join(root, 'link.json'), 'utf8'));
  const rpc = async (method, params, key = 'mine') => (await (await fetch(link.url ?? `http://127.0.0.1:${link.port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${link.token}`, 'X-Ade-Chat': 'main', 'X-Ade-Project': 'p', 'X-Ade-Agent': mainAgent, 'X-Ade-Key': key }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const call = async (name, args, key) => { const { result } = await rpc('tools/call', { name, arguments: args }, key); return { text: result.content[0].text, failed: result.isError === true, id: /도우미 ID: ([\w-]+)/.exec(result.content[0].text)?.[1] }; };
  return { root, directory, cwd, chats, events, env, full, roles, work, rpc, call, open, get main() { return chats.get('main'); }, sides: () => chats.get('main').state().sides ?? [], said: id => (events.get(id) ?? []).filter(event => event.kind === 'user' || event.kind === 'steer').map(event => event.text), log: async () => (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}

test('work of a role runs on its account and comes back as the tool\'s answer', { timeout: 60_000 }, async t => {
  const r = await rig(t), hello = (await r.rpc('initialize', {})).result; assert.match(hello.instructions, /hand that part over with role_work on your own, without asking first/); assert.match(hello.instructions, /이미지·리소스 \(Codex '지피티'\)/);
  const { tools } = (await r.rpc('tools/list', {})).result; assert.deepEqual(tools.map(tool => tool.name), ['role_work', 'role_wait']); assert.deepEqual(tools[0].inputSchema.properties.role.enum, ['이미지·리소스']);
  const first = await r.call('role_work', { role: '이미지·리소스', task: '로고를 그려 줘' }); assert.equal(first.failed, false, first.text); assert.match(first.text, /codex heard: \[역할 작업\]/); assert.match(first.text, /로고를 그려 줘/); assert.ok(first.id);
  const [side] = r.sides(); assert.deepEqual([side.id, side.agent, side.title, side.helper, side.owed], [first.id, 'codex', '로고를 그려 줘', { role: 'r1', name: '이미지·리소스' }, undefined]);
  assert.deepEqual((await r.log()).filter(item => item.said).map(item => [item.tool, item.account]), [['codex', 'g']]); assert.deepEqual(r.said('main'), [], 'the chat itself hears nothing twice');
  // Changing it goes to the one that made it, without the rules again.
  const second = await r.call('role_work', { role: '이미지·리소스', task: '더 파랗게', helper: first.id }); assert.match(second.text, /codex heard: 더 파랗게/); assert.equal(second.id, first.id); assert.equal(r.sides().length, 1); assert.equal((await r.log()).filter(item => item.start).length, 1);
  // It is no chat of its own anywhere else.
  assert.deepEqual((await closedChats({ directory: r.directory, open: () => false })).map(item => item.id).filter(id => id !== 'main'), []); assert.equal(r.chats.get(first.id).role(), 'helper');
  // After a restart it is opened again when it is needed.
  await r.chats.get(first.id).close(); r.chats.delete(first.id); assert.match((await r.call('role_work', { role: '이미지·리소스', task: '하나 더', helper: first.id })).text, /codex heard: 하나 더/); assert.equal((await r.log()).findLast(item => item.start).start, 'resume');
});

test('a caller that is not the chat gets nothing, and what cannot be handed over is said', { timeout: 60_000 }, async t => {
  const r = await rig(t); assert.equal((await r.call('role_work', { role: '이미지·리소스', task: 'x' }, 'other')).failed, true); assert.deepEqual((await r.rpc('tools/list', {}, 'other')).result.tools, []); assert.equal((await r.rpc('initialize', {}, 'other')).result.instructions, undefined);
  for (const [args, why] of [[{ role: '없는 역할', task: 'x' }, /그런 역할이 없습니다/], [{ role: '이미지·리소스', task: ' ' }, /맡길 일을/], [{ role: '이미지·리소스', task: 'x', helper: 'nobody' }, /도우미가 없습니다/]]) { const answer = await r.call('role_work', args); assert.equal(answer.failed, true); assert.match(answer.text, why); }
  r.full.g = { label: '5시간 한도', resetsAt: Date.now() + 3600_000 }; const full = await r.call('role_work', { role: '이미지·리소스', task: 'x' }); assert.equal(full.failed, true); assert.match(full.text, /'지피티'\)이 5시간 한도에 닿았습니다\. .*초기화됩니다/); delete r.full.g;
  await r.main.set({ permissionMode: 'plan' }); assert.match((await r.call('role_work', { role: '이미지·리소스', task: 'x' })).text, /계획 모드/); await r.main.set({ permissionMode: 'default' });
  assert.equal((await r.call('role_wait', {})).failed, true); assert.deepEqual(r.sides(), [], 'nothing was started');
  r.env.broken = ['g']; const broken = await r.call('role_work', { role: '이미지·리소스', task: 'x' }); assert.equal(broken.failed, true); assert.match(broken.text, /시작하지 못했습니다/); assert.deepEqual(r.sides(), []);
  const out = await rig(t, { signedOut: ['g'] }); assert.match((await out.call('role_work', { role: '이미지·리소스', task: 'x' })).text, /로그아웃/);
});

test('a role on a token account: works on it, and a token that ended is said to need a new one, not a sign-in', { timeout: 60_000 }, async t => {
  const r = await rig(t, { tokens: ['g'] }), ask = () => r.call('role_work', { role: '이미지·리소스', task: 'x' }); assert.match((await ask()).text, /codex heard/);
  r.env.ended = ['g']; const ended = await ask(); assert.equal(ended.failed, true); assert.match(ended.text, /맡은 계정의 토큰이 만료되었거나 취소되어/); assert.doesNotMatch(ended.text, /다시 로그인/);
  // Once the app knows (account-rotation.js), nothing is started on it any more.
  const sides = r.sides().length; r.full.g = { kind: 'token', label: '토큰' }; const known = await ask(); assert.equal(known.failed, true); assert.match(known.text, /'이미지·리소스' 역할의 계정.*토큰이 만료되었거나 취소되었습니다/); assert.equal(r.sides().length, sides);
});

test('what takes longer comes in as a message, and can be waited for', { timeout: 60_000 }, async t => {
  const r = await rig(t, { waitMs: 500 }), late = await r.call('role_work', { role: '이미지·리소스', task: 'hang 오래 걸리는 일' }); assert.equal(late.failed, false); assert.match(late.text, /아직 일하는 중입니다/); assert.ok(r.sides()[0].owed);
  assert.match((await r.call('role_work', { role: '이미지·리소스', task: '또', helper: late.id })).text, /아직 일하는 중/);
  await until(() => r.said('main').length === 1); assert.match(r.said('main')[0], /^맡긴 일의 결과가 왔습니다\.\n\ncodex heard/); assert.equal(r.events.get('main').find(event => event.kind === 'user').by, 'ade'); await until(() => !r.sides()[0].owed);
  const quick = await r.call('role_work', { role: '이미지·리소스', task: 'hang 뒤에서', background: true }); assert.match(quick.text, /^맡겼습니다/); let got; for (let i = 0; i < 8 && !(got && !/아직/.test(got.text)); i++) got = await r.call('role_wait', { helper: quick.id });
  assert.match(got.text, /codex heard/); await wait(200); assert.equal(r.said('main').length, 1, 'told once: whoever waited has it');
});

test('a failure says what stopped it, and the user\'s stop reaches the helper', { timeout: 60_000 }, async t => {
  const r = await rig(t); r.env.full = ['g']; const limit = await r.call('role_work', { role: '이미지·리소스', task: '그려' }); assert.equal(limit.failed, true); assert.match(limit.text, /맡은 계정이 사용 한도에 닿아 끝내지 못했습니다/); r.env.full = [];
  const running = r.call('role_work', { role: '이미지·리소스', task: 'hang' }); await until(() => r.sides().some(side => side.owed)); await wait(150); await r.work.stopped('p', 'main'); const stopped = await running; assert.equal(stopped.failed, true); assert.match(stopped.text, /사용자가 멈췄습니다/); assert.ok(r.sides().every(side => !side.owed));
  const left = await r.call('role_work', { role: '이미지·리소스', task: 'hang', background: true }); await r.work.stopped('p', 'main'); assert.ok(r.sides().find(side => side.id === left.id).owed, 'work left to run on its own goes on'); await r.work.ended('p', 'main'); assert.ok(r.sides().every(side => !side.owed)); await wait(300); assert.deepEqual(r.said('main'), []);
});

test('files a helper made for the chat are the chat\'s to show', { timeout: 60_000 }, async t => {
  const r = await rig(t, { waitMs: 100 }), asked = await r.call('role_work', { role: '이미지·리소스', task: 'hold 그림', background: true }), helper = r.chats.get(asked.id);
  await writeFile(path.join(helper.mediaDir, 'logo.png'), 'new'); await writeFile(path.join(r.main.mediaDir, 'logo.png'), 'other'); await writeFile(path.join(r.root, 'go'), '');
  await until(() => r.said('main').length === 1); const file = path.join(r.main.mediaDir, 'logo-2.png'); assert.ok(r.said('main')[0].includes(`받은 파일:\n${file}`)); assert.equal(await readFile(file, 'utf8'), 'new'); assert.equal(await readFile(path.join(r.main.mediaDir, 'logo.png'), 'utf8'), 'other');
});

test('no more helpers than there is room for, and the oldest makes way', { timeout: 60_000 }, async t => {
  const r = await rig(t, { waitMs: 100 }); for (let i = 0; i < 4; i++) assert.equal((await r.call('role_work', { role: '이미지·리소스', task: `hang ${i}`, background: true })).failed, false);
  assert.match((await r.call('role_work', { role: '이미지·리소스', task: 'one more', background: true })).text, /이미 4개가 일하는 중/); await until(() => r.sides().every(side => !side.owed));
  const names = r.sides().map(side => side.id); assert.equal(names.length, 4);
  for (let i = names.length; i < HELPER_LIMIT; i++) names.push((await r.call('role_work', { role: '이미지·리소스', task: `t${i}`, background: true })).id), await until(() => r.sides().every(side => !side.owed));
  const last = await r.call('role_work', { role: '이미지·리소스', task: 'last', background: true }); assert.deepEqual(r.sides().map(side => side.id), [...names.slice(1), last.id]); assert.equal(r.chats.has(names[0]), false);
});

test('whom a chat can hand work to: not itself, nobody removed, artifacts for a Codex chat', () => {
  const people = { a: { id: 'a', label: 'A', kind: 'claude-login' }, g: { id: 'g', label: 'G', kind: 'codex-login' } }, list = [drawing, { ...drawing, id: 'r2', name: '글', agent: 'claude', account: 'a' }, { ...drawing, id: 'r3', name: '없음', account: 'gone' }, { ...drawing, id: 'r4', name: '꺼짐', off: true }];
  let artifact = 'a'; const work = createAccountRoles({ roles: () => list, artifactAccount: () => artifact, find: (agent, id) => people[id]?.kind.startsWith(agent) ? people[id] : undefined, room: async () => null, host: {} }), names = chat => work.usable(chat).map(role => role.name);
  assert.deepEqual(names({ agent: 'claude', account: 'a', model: 'opus' }), ['이미지·리소스'], 'its own account is itself'); assert.deepEqual(names({ agent: 'codex', account: 'g', model: 'gpt' }), ['글', '아티팩트']); artifact = ''; assert.deepEqual(names({ agent: 'codex', account: 'g' }), ['글']);
  list[1].model = 'haiku'; assert.deepEqual(names({ agent: 'claude', account: 'a', model: 'opus' }), ['이미지·리소스', '글'], 'another model of it is not'); assert.deepEqual(names({ agent: 'claude', account: 'a', model: 'haiku' }), ['이미지·리소스']);
  assert.equal(work.server({ agent: 'claude', account: 'a' }, {}), null, 'nothing before it listens');
});

test('chats of the orchestration mode, side chats, the scheduler and other tools get no roles', { timeout: 30_000 }, async t => {
  const r = await rig(t), given = context => r.work.server({ agent: 'claude', account: 'a', ...context }, { X: '1' }); const server = given({}); assert.equal(server.name, ROLES_SERVER); assert.deepEqual(server.env, { X: '1' }); assert.equal(server.autoApprove, true); assert.match(server.prompt, /이미지·리소스/);
  for (const context of [{ role: 'orchestrator' }, { role: 'helper' }, { side: true }, { scheduler: true }, { agent: 'grok' }]) assert.equal(given(context), null, JSON.stringify(context));
  const before = server.stamp; r.roles[0] = { ...drawing, work: '아이콘' }; assert.notEqual(given({}).stamp, before, 'a change reaches a chat that is open'); r.roles.length = 0; assert.equal(given({}), null);
});

// Codex names a tool of a server by the tool alone and gives its answer as JSON; the page knows the work by the name Claude gives it.
test('a hand-over in a Codex chat is recorded like one in a Claude chat', { timeout: 30_000 }, async t => {
  const r = await rig(t, { mainAgent: 'codex' }); await r.main.send('handed'); await until(() => r.events.get('main').some(event => event.kind === 'result')); const events = r.events.get('main');
  const [use] = events.find(event => event.kind === 'message' && event.blocks[0].type === 'tool_use').blocks; assert.equal(use.name, 'mcp__ade_roles__role_work'); assert.equal(isRoleTool(use.name), true); assert.equal(use.input.role, '글');
  assert.equal(events.find(event => event.kind === 'tool_result').content, '다듬었습니다.\n\n[역할: 글 · 도우미 ID: h-1]');
});

test('the app went down in the middle: the user is told, the agent is not set to work', { timeout: 60_000 }, async t => {
  const r = await rig(t, { waitMs: 50 }), asked = await r.call('role_work', { role: '이미지·리소스', task: 'hang 반쯤', background: true }), helper = r.chats.get(asked.id); await helper.close(); r.chats.delete(asked.id); const main = r.main; await main.close(); r.chats.delete('main'); await r.open('main', 'claude');
  assert.ok(r.sides()[0].owed); await r.work.opened('p', 'main'); const note = () => r.events.get('main').find(event => event.subtype === 'account_role'); await until(note); // the last thing of it
  assert.match(note().text, /끝나기 전에 멈췄습니다/); assert.equal(Boolean(r.sides()[0].owed), false); assert.deepEqual(r.said('main'), []);
});
