// A chat that goes on with another AI tool (chat-cross.js): what it takes along, and the way there and back with both CLIs stood in for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { ROTATE_TEXT, accountKey, createAccountRotation } from '../apps/local-server/src/account-rotation.js';
import { buildTalk, claudeTalk, codexTalk, crossMeta, crossOver, fitTalk, lastCrossing, parkedSessions, talkItems, toolSegments, writeClaudeTalk } from '../apps/local-server/src/chat-cross.js';

const HOUR = 3600_000, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (ready, what = () => 'did not settle') => { for (const end = performance.now() + 8000; performance.now() < end;) { if (await ready()) return; await wait(10); } assert.fail(what()); };
const temp = async (t, end) => { const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ade-cross-'))); t.after(async () => { await end?.(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }); return dir; };
const said = (seq, text, more) => ({ kind: 'user', text, seq, ...more }), answer = (seq, text, more) => ({ kind: 'message', id: `m${seq}`, blocks: [{ type: 'text', text }], seq, ...more });
const call = (seq, id, input, more) => ({ kind: 'message', id: `m${seq}`, blocks: [{ type: 'tool_use', id, name: 'Bash', input }], seq, ...more }), result = (seq, id, content, more) => ({ kind: 'tool_result', toolUseId: id, content, seq, ...more });
const swap = (seq, from, agent, more) => ({ kind: 'divider', reason: 'swap', from, agent, slot: agent, left: from, text: '', seq, ...more });

test('the conversation as it is told: what was said, what the tools were asked and answered, nothing of the subagents or the thinking', () => {
  const events = [said(1, 'old'), { kind: 'divider', reason: 'compact', seq: 2 }, said(3, 'hello', { images: 2 }), { kind: 'message', id: 'a', blocks: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'I will' }], seq: 4 },
    { kind: 'message', id: 'a', blocks: [{ type: 'text', text: 'I will look' }, { type: 'tool_use', id: 't1', name: 'mcp__x__y z', input: { a: 1 } }], seq: 5 }, result(6, 't1', [{ type: 'text', text: 'found' }, { type: 'image' }]),
    call(7, 'sub', {}, { parentToolUseId: 't9' }), result(8, 'sub', 'inside', { parentToolUseId: 't9' }), { kind: 'steer', phase: 'queued', text: 'queued only', seq: 9 }, { kind: 'steer', phase: 'applied', text: 'and this', seq: 10 },
    { kind: 'shell', phase: 'start', id: 's', command: 'ls', cwd: '/w', seq: 11 }, { kind: 'shell', phase: 'end', id: 's', exitCode: 0, stdout: 'a.txt', seq: 12 }, said(13, '/compact'), call(14, 't2', { command: 'sleep' }), swap(15, 'claude', 'codex'), answer(16, 'done')];
  const items = talkItems(events);
  assert.deepEqual(items.map(item => item.role ?? 'call'), ['user', 'assistant', 'call', 'user', 'user', 'call', 'assistant'], 'a crossing is no break in what was said, a compact is');
  assert.equal(items[0].text, 'hello\n[2 image(s) were attached here]'); assert.equal(items[1].text, 'I will look', 'a message told again counts once');
  assert.deepEqual(items[2], { call: { name: 'mcp__x__y_z', input: { a: 1 } }, result: { text: 'found\n[image]', isError: false } }); assert.match(items[4].text, /\$ ls\n\(exit code 0\)\na\.txt/);
  assert.equal(items[5].result, null); assert.match(fitTalk(items).items[5].result.text, /cut off/);
  assert.deepEqual(talkItems(events, { since: 10, until: 13 }).map(item => item.role), ['user']); assert.deepEqual(talkItems([]), []); assert.equal(buildTalk([], { from: 'claude' }), null);
});

test('a long conversation is shortened from its oldest tool output on, and never loses the first request', () => {
  const events = [said(1, 'the first request')]; for (let i = 0; i < 60; i++) events.push(call(10 + i * 2, `t${i}`, { command: `run ${i}`, note: 'n'.repeat(3000) }), result(11 + i * 2, `t${i}`, `${i} ${'x'.repeat(9000)}`));
  events.push(said(500, 'the last request'));
  const whole = fitTalk(talkItems(events)), outputs = whole.items.filter(item => item.call).map(item => item.result.text.length);
  assert.equal(whole.dropped, 0); assert.ok(outputs[0] < 700 && outputs.at(-1) > 7000 && outputs.at(-1) < 8200, `${outputs[0]} ${outputs.at(-1)}`); assert.ok(JSON.stringify(whole.items[1].call.input).length < 1300);
  const tight = fitTalk(talkItems(events), 12_000); assert.ok(tight.tokens <= 12_000 && tight.dropped > 0); assert.equal(tight.items[0].text, 'the first request'); assert.equal(tight.items.at(-1).text, 'the last request');
  const talk = buildTalk(events, { from: 'claude', budget: 12_000, record: '/r/events.jsonl' }); assert.match(talk.note, /ran in Claude Code so far/); assert.match(talk.note, /older entries were left out/); assert.match(talk.note, /\/r\/events\.jsonl/);
  assert.match(buildTalk(events, { from: 'codex', resumed: true }).note, /went on in Codex/);
});

test('each tool gets it in the form it reads', async t => {
  const talk = buildTalk([said(1, 'hi'), call(2, 't', { command: 'ls' }), result(3, 't', 'no such file', { isError: true }), answer(4, 'nothing there')], { from: 'claude' }), codex = codexTalk(talk);
  assert.deepEqual(codex.map(item => item.type), ['message', 'message', 'function_call', 'function_call_output', 'message']); assert.equal(codex[2].call_id, codex[3].call_id); assert.deepEqual(JSON.parse(codex[2].arguments), { command: 'ls' });
  assert.deepEqual([codex[1].content[0].type, codex[4].content[0].type], ['input_text', 'output_text']);
  const lines = claudeTalk(talk, { sessionId: 's', cwd: '/w', parent: 'p' }); assert.equal(lines[0].parentUuid, 'p'); for (let i = 1; i < lines.length; i++) assert.equal(lines[i].parentUuid, lines[i - 1].uuid);
  assert.deepEqual(lines.map(line => line.type), ['user', 'user', 'assistant', 'user', 'assistant']); assert.equal(lines[3].message.content[0].tool_use_id, lines[2].message.content[0].id); assert.equal(lines[3].message.content[0].is_error, true);
  assert.ok(lines.filter(line => line.type === 'assistant').every(line => line.message.model === '<synthetic>' && line.message.usage.input_tokens === 0), 'no model wrote them: they count for no usage');

  const configDir = await temp(t), cwd = path.join(configDir, 'my work'), made = await writeClaudeTalk(talk, { configDir, cwd }), file = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${made.sessionId}.jsonl`);
  assert.equal((await readFile(file, 'utf8')).trim().split('\n').length, 5); assert.equal(made.resumed, false);
  // Back to a session: after the last line of the main conversation, also when a line was cut off by a crash.
  await appendFile(file, JSON.stringify({ type: 'user', uuid: 'side', isSidechain: true }) + '\n{"uuid":"broken');
  const last = JSON.parse((await readFile(file, 'utf8')).split('\n')[4]).uuid, again = await writeClaudeTalk(talk, { configDir, cwd, sessionId: made.sessionId, file }), all = (await readFile(file, 'utf8')).split('\n');
  assert.deepEqual(again, { sessionId: made.sessionId, resumed: true }); assert.equal(JSON.parse(all[7]).parentUuid, last);
});

test('the session of the tool it leaves is put away, and taken back when there is room in it', () => {
  const meta = { agent: 'claude', account: 'a', sessionId: 's1', model: 'opus', effort: 'high', costBase: 3, permissionMode: 'plan', addDirs: ['/x'], limitWait: { x: 1 }, limit: { share: 5, base: { p: 1 }, stop: 1 }, accountPick: true };
  const there = crossMeta(meta, { agent: 'codex', account: 'g', auth: 'login', seq: 10, reading: { tokens: 100_000, window: 200_000 } });
  assert.equal(there.resumed, false); assert.deepEqual(there.meta.carry, { since: 0 }); assert.deepEqual(there.meta.tools.claude, { sessionId: 's1', model: 'opus', effort: 'high', costBase: 3, seq: 10, tokens: 100_000, window: 200_000 });
  assert.deepEqual([there.meta.agent, there.meta.account, there.meta.sessionId, there.meta.model, there.meta.effort, there.meta.permissionMode, there.meta.limitWait, there.meta.accountPick], ['codex', 'g', undefined, undefined, undefined, 'plan', undefined, undefined]);
  assert.deepEqual(there.meta.limit, { share: 5 }); assert.deepEqual(there.meta.addDirs, ['/x']); assert.deepEqual(parkedSessions(there.meta), [{ agent: 'claude', sessionId: 's1' }]); assert.equal(meta.limit.stop, 1);
  const on = { ...there.meta, sessionId: 'c1', lastModel: 'gpt' }, back = added => crossMeta(on, { agent: 'claude', account: 'b', auth: 'login', seq: 20, added });
  const home = back(() => 10_000); assert.equal(home.resumed, true); assert.deepEqual([home.meta.sessionId, home.meta.model, home.meta.costBase, home.meta.carry], ['s1', 'opus', 3, { since: 10 }], 'both Claude accounts share one history'); assert.ok(home.meta.tools['codex:g'] && !home.meta.tools.claude);
  const full = back(() => 60_000); assert.equal(full.resumed, false); assert.deepEqual([full.meta.sessionId, full.meta.model, full.meta.costBase, full.meta.carry], [undefined, 'opus', 0, { since: 0 }], 'too full to go on: a new one, with the model of before');
  assert.equal(crossMeta(on, { agent: 'codex', account: 'h', auth: 'login', seq: 20 }).resumed, false, 'another Codex account has no such thread');
  assert.equal(crossMeta(meta, { agent: 'codex', account: 'g', auth: 'login', seq: 1, mode: 'auto' }).meta.permissionMode, 'plan'); assert.equal(crossMeta({ agent: 'claude' }, { agent: 'codex', account: 'g', auth: 'login', seq: 1, mode: 'auto' }).meta.permissionMode, 'auto');
});

test('what counts one tool\'s usage reads only what that tool wrote', () => {
  const events = [said(1, 'a'), swap(2, 'claude', 'codex'), said(3, 'b'), swap(4, 'codex', 'claude', { resumed: true }), said(5, 'c'), swap(6, 'claude', 'codex'), said(7, 'd')], seqs = agent => toolSegments(events, agent).map(event => event.seq);
  assert.deepEqual(seqs('claude'), [1, 5]); assert.deepEqual(seqs('codex'), [3, 4, 7], 'a new session is marked, one gone back to is not'); assert.deepEqual(toolSegments([said(1, 'a')], 'codex').length, 1); assert.equal(lastCrossing(events), 5);
});

// ── a chat on its way ──
const script = fileURLToPath(new URL('./fixtures/fake-two-tools.mjs', import.meta.url));
const PEOPLE = { a: ['claude', '클로드'], b: ['claude', '클로드 둘'], g: ['codex', '지피티'], h: ['codex', '지피티 둘'] };
async function open(t, { list = ['a', 'g'], on = true, full = [], broken = [], defaults = {}, agent: first = 'claude', ...extra } = {}) {
  let chat, live = [];
  const root = await temp(t, async () => { await Promise.all(live.map(item => item.close())); }), directory = path.join(root, 'data'), cwd = path.join(root, 'work'), logFile = path.join(root, 'log.jsonl'); await mkdir(directory); await mkdir(cwd); await writeFile(logFile, '');
  const settings = { on, accounts: list.map(id => ({ id, ...(PEOPLE[id][0] === 'codex' && { agent: 'codex' }) })) }, refusing = new Set(full), failing = new Set(broken), use = {}, events = [], kind = tool => tool === 'codex' ? 'codex-login' : 'claude-login';
  const find = (id, tool) => PEOPLE[id]?.[0] === tool ? { id, label: PEOPLE[id][1], kind: kind(tool) } : undefined;
  const rotation = createAccountRotation({ settings: () => settings, account: find, waitMs: 200, readUsage: async id => ({ readAt: Date.now(), windows: Object.entries(use[id] ?? {}).map(([key, percent]) => ({ key, percent, resetsAt: Date.now() + 2 * HOUR })) }) });
  const start = async (agent, given) => {
    const next = await openChatSession({ directory, id: 'c', cwd, agent, defaults: given, rotation, limitPollMs: 40, executable: process.execPath, executableArgs: [script, agent], readUsage: async () => ({ windows: [] }), onEvent: event => events.push(event),
      accounts: { get: id => find(id, agent), legacyId: () => Object.keys(PEOPLE).find(id => PEOPLE[id][0] === agent), authOf: () => 'login', keyId: () => null, identity: () => null, prepare: async id => agent === 'codex' ? { codexHome: path.join(root, id) } : {} },
      env: id => ({ FAKE_ACCOUNT: id ?? '', FAKE_LOG: logFile, FAKE_FULL: [...refusing].join(), FAKE_BROKEN: [...failing].join(), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex') }),
      cross: target => crossOver(chat, { auth: 'login', ...target }, { open: tool => start(tool), told: event => events.push(event), sorry: error => { rotation.skip(accountKey(target.agent, target.account)); return `옮기지 못했습니다. ${error.message}`; } }), ...extra });
    live.push(next); return chat = next;
  };
  await start(first, { account: list.find(id => PEOPLE[id][0] === first), ...defaults });
  const rig = { root, cwd, directory, settings, refusing, failing, use, events, get chat() { return chat; }, get state() { return chat.state(); },
    log: async () => (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)), meta: async () => JSON.parse(await readFile(path.join(directory, 'chat', 'c', 'meta.json'), 'utf8')),
    record: async () => (await readFile(path.join(directory, 'chat', 'c', 'events.jsonl'), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)),
    results: () => events.filter(event => event.kind === 'result').map(event => [event.account, event.status]), notes: () => events.filter(event => event.reason === 'swap' || event.subtype === 'account_rotate').map(event => event.text), errors: () => events.filter(event => event.kind === 'error').map(event => event.message),
    done: count => until(() => rig.results().length >= count && chat.state().status === 'idle' && !chat.state().limitWait?.moving, () => `results ${JSON.stringify(rig.results())}, errors ${JSON.stringify(rig.errors())}, ${chat.state().status}`), reopen: async () => { const agent = chat.agent; await chat.close(); return start(agent); } };
  return rig;
}

test('at its limit a Claude chat goes on with Codex: the same chat, told everything so far', { timeout: 60_000 }, async t => {
  const rig = await open(t); await rig.chat.send('use the tool'); await rig.done(1); rig.refusing.add('a'); await rig.reopen();
  await rig.chat.send('build it'); await rig.done(3);
  assert.deepEqual(rig.results(), [['a', 'success'], ['a', 'failed'], ['g', 'success']]); assert.deepEqual(rig.notes(), ["'클로드' 계정이 5시간 한도에 닿아 Codex의 '지피티' 계정으로 바꿨습니다."]); assert.deepEqual(rig.errors(), []);
  assert.deepEqual([rig.chat.agent, rig.state.account.id, rig.state.limitWait, rig.state.lastAccount], ['codex', 'g', null, 'g']);
  const log = await rig.log(), told = log.find(item => item.injected).injected; assert.match(told[0], /ran in Claude Code so far/); assert.deepEqual(told.slice(1), ['use the tool', 'Read {"file_path":"plan.md"}', 'the plan says blue', 'claude heard: use the tool', 'build it']);
  assert.equal(log.at(-1).said.includes(ROTATE_TEXT), true); assert.equal(rig.events.findLast(event => event.kind === 'user').by, 'ade');
  // Every line once, in one record that a window can read from the start.
  const record = await rig.record(), seqs = record.map(event => event.seq); assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y)); assert.equal(new Set(seqs).size, seqs.length); assert.deepEqual(record.filter(event => event.reason === 'swap').map(event => [event.from, event.agent, event.slot, event.left]), [['claude', 'codex', 'codex:g', 'claude']]);
  await rig.chat.send('more'); await rig.done(4); assert.equal(rig.results().at(-1)[0], 'g'); assert.equal((await rig.log()).filter(item => item.injected).length, 1, 'told once');
  const again = await rig.reopen(); assert.equal(again.agent, 'codex'); assert.equal(again.state().rotation.on, true); await again.send('after a restart'); await rig.done(5); assert.deepEqual([(await rig.log()).filter(item => item.injected).length, (await rig.log()).findLast(item => item.start).start], [1, 'resume']);
});

test('and back again: the session it left goes on, told only what it missed', { timeout: 60_000 }, async t => {
  const rig = await open(t, { full: ['a'] }); await rig.chat.send('one'); await rig.done(2); const thread = rig.state.sessionId;
  rig.refusing.delete('a'); rig.refusing.add('g'); await rig.reopen(); rig.use.a = { session: 1 }; await wait(10);
  // The refusal is remembered until its reset or a newer reading that shows room.
  const clock = Date.now; let ahead = 10; Date.now = () => clock() + ahead * 60_000; t.after(() => { Date.now = clock; });
  await rig.chat.send('two'); await rig.done(4); assert.deepEqual(rig.results().at(-1), ['a', 'success']); assert.equal(rig.chat.agent, 'claude');
  let start = (await rig.log()).findLast(item => item.start); assert.deepEqual([start.tool, start.start], ['claude', 'resume']); assert.equal(start.knows[0], 'one'); assert.match(start.knows[1], /went on in Codex/); assert.deepEqual(start.knows.slice(2), [ROTATE_TEXT, 'codex heard: ' + ROTATE_TEXT, 'two']);
  const parked = (await rig.meta()).tools['codex:g']; assert.equal(parked.sessionId, thread);
  // Out and in once more by hand: now both have a session to go back to.
  rig.refusing.clear(); rig.use.g = { session: 1 }; ahead = 20; await rig.chat.pickAccount({ agent: 'codex', account: 'g' }); assert.equal(rig.chat.agent, 'codex'); assert.equal(rig.state.sessionId, thread); let log = await rig.log(); assert.equal(log.findLast(item => item.start).start, 'resume'); const missed = log.findLast(item => item.injected).injected; assert.match(missed[0], /went on in Claude Code/); assert.deepEqual(missed.slice(1), [ROTATE_TEXT, 'claude heard: ' + ROTATE_TEXT]); assert.equal(log.findLast(item => item.start).knows.at(-1), 'two', 'the refused message it knows itself');
  await rig.chat.send('three'); await rig.done(5); assert.equal(rig.results().at(-1)[0], 'g');
  await rig.chat.pickAccount({ agent: 'claude', account: 'a' }); await rig.chat.send('four'); await rig.done(6); start = (await rig.log()).findLast(item => item.start); assert.equal(start.start, 'resume'); assert.deepEqual(start.knows.slice(-3).map(text => text.slice(0, 30)), ['[ADE] While this session was p', 'three', 'codex heard: three']);
  assert.deepEqual(rig.errors(), []); assert.deepEqual(Object.keys((await rig.meta()).tools), ['codex:g']);
});

test('between two Codex accounts the conversation is told again: a thread belongs to its account', { timeout: 60_000 }, async t => {
  const rig = await open(t, { agent: 'codex', list: ['g', 'h', 'a'], full: ['g'] }); await rig.chat.send('one'); await rig.done(2);
  assert.deepEqual(rig.results(), [['g', 'failed'], ['h', 'success']]); assert.deepEqual([rig.chat.agent, rig.state.account.id], ['codex', 'h']); assert.deepEqual(rig.notes(), ["'지피티' 계정이 5시간 한도에 닿아 '지피티 둘' 계정으로 바꿨습니다."]);
  assert.equal((await rig.log()).filter(item => item.start === 'new').length, 2); assert.deepEqual((await rig.log()).find(item => item.injected).injected.slice(1), ['one']); assert.deepEqual(await readdir(path.join(rig.root, 'h')).then(names => names.length), 1);
});

test('one that does not start is undone: the chat goes on where it was, and says why', { timeout: 60_000 }, async t => {
  const rig = await open(t, { list: ['a', 'g', 'b'], full: ['a'], broken: ['g'] }); await rig.chat.send('one'); await rig.done(2);
  assert.deepEqual(rig.results(), [['a', 'failed'], ['b', 'success']], 'the next one of the list is taken'); assert.equal(rig.chat.agent, 'claude'); assert.match(rig.notes()[1], /옮기지 못했습니다/); assert.match(rig.notes()[2], /'클로드 둘' 계정으로 바꿨습니다/);
  assert.equal((await rig.record()).filter(event => event.reason === 'swap').length, 0, 'the record says nothing of a move that did not happen'); assert.equal((await rig.meta()).tools, undefined); assert.equal((await rig.meta()).carry, undefined);
  const alone = await open(t, { full: ['a'], broken: ['g'] }); await alone.chat.send('one'); await until(() => alone.state.limitWait && !alone.state.limitWait.moving && alone.chat.agent === 'claude' && alone.notes().length > 1); await wait(150);
  assert.deepEqual(alone.results(), [['a', 'failed']]); assert.equal(alone.notes().length, 2, 'no going round in circles'); alone.failing.clear(); await assert.rejects(alone.chat.pickAccount({ agent: 'codex', account: 'nobody' }), { code: 'CHAT_UNSUPPORTED' });
});

test('words typed while it waits for background work go to the next tool, instead of ADE\'s own', { timeout: 60_000 }, async t => {
  const rig = await open(t, { full: ['a'], limitPollMs: 60_000 }); await rig.chat.send('limit in the background'); await until(() => rig.results().length === 1); assert.equal(rig.state.limitWait.moving, true); assert.equal(rig.chat.agent, 'claude');
  await assert.rejects(rig.chat.pickAccount({ agent: 'codex', account: 'g' }), { code: 'CHAT_BUSY' });
  assert.deepEqual(await rig.chat.send('and then this'), { steered: true, held: true }); await rig.done(2);
  assert.deepEqual((await rig.log()).filter(item => item.said).map(item => [item.tool, item.said.includes('and then this')]), [['claude', false], ['codex', true]]); assert.deepEqual(rig.errors(), []);
});

test('off, or in a chat the user picked the account for, nothing crosses by itself', { timeout: 60_000 }, async t => {
  const off = await open(t, { on: false, full: ['a'] }); await off.chat.send('one'); await off.done(1); await wait(120); assert.equal(off.chat.agent, 'claude'); assert.ok(off.state.limitWait); await assert.rejects(off.chat.pickAccount({ agent: 'codex', account: 'g' }), { code: 'CHAT_UNSUPPORTED' });
  // A new chat stays with the tool it was opened with, whatever stands first in the list; once it moved by hand it stays there too.
  const list = await open(t, { list: ['g', 'a'] }); await list.chat.send('one'); await list.done(1); assert.deepEqual(list.results(), [['a', 'success']]);
  await list.chat.pickAccount({ agent: 'codex', account: 'g' }); await list.chat.pickAccount({ agent: 'claude', account: 'a' }); await list.chat.send('two'); await list.done(2); assert.equal(list.results()[1][0], 'a');
});

test('a chat that nothing was said in changes its tool without a trace', { timeout: 60_000 }, async t => {
  const rig = await open(t); await rig.chat.pickAccount({ agent: 'codex', account: 'g' }); assert.equal(rig.chat.agent, 'codex'); assert.deepEqual(rig.notes(), []); await rig.chat.send('hi'); await rig.done(1);
  const log = await rig.log(); assert.equal(log.filter(item => item.injected).length, 0); assert.equal((await rig.record()).some(event => event.reason === 'swap'), false);
});
