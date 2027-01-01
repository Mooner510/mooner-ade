// The user's standing rules for every orchestrator (docs/ORCHESTRATOR.md, "지속 규칙"): kept in one file for all of them, changed only by the user, proposed
// by an orchestrator as a card, taken back per change while no later change of the same rule is in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createInbox } from '../apps/local-server/src/orchestration/inbox.js';
import { createOrchRoutes } from '../apps/local-server/src/orchestration/routes.js';
import { createRules, RULES } from '../apps/local-server/src/orchestration/rules.js';
import { orchestrationSettings, orchConfig } from '../apps/local-server/src/orchestration/settings.js';
import { callTool, toolsFor } from '../apps/local-server/src/orchestration/tools.js';
import { chatPrompt, setStandingRules, ORCHESTRATOR_PROMPT } from '../apps/local-server/src/chat-prompt.js';
import { orchNotice } from '../apps/web/src/orchestration/notify.ts';
import { DEVICE } from '../apps/local-server/src/device-role.js';

async function rig(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-orch-rules-')));
  t.after(async () => { setStandingRules(null); await fs.rm(root, { recursive: true, force: true }); });
  let clock = 1_000_000, ids = 0;
  const file = path.join(root, 'orchestration', 'rules.json'), told = [];
  const make = () => createRules({ file, now: () => (clock += 1000), newId: () => `id${String(++ids).padStart(4, '0')}`.slice(0, 6), changed: () => told.push('changed') });
  const rules = make();
  const store = createOrchStore({ root: path.join(root, 'data'), now: () => clock });
  const entry = await store.create({ title: '오케', agent: 'claude', config: orchConfig({ access: 'manual', projects: [] }) });
  const sent = [], events = [];
  const chat = { sent, busTag: () => 'tag', state: () => ({ status: 'idle', capabilities: { steer: true } }), send: async (text, images, options = {}) => { sent.push({ text, ...options }); } };
  const inbox = createInbox({ store, now: () => clock, newId: () => `ask-${++ids}`.padEnd(10, '0'), host: { rules, chat: () => chat, orchestratorChat: async () => chat, runnerChat: async () => null, member: () => null, changed: list => events.push(...(list ?? [])) } });
  const settings = orchestrationSettings({});
  const route = createOrchRoutes({ store, inbox, rules, host: { settings: () => settings, home: async () => ({}), openChat: async () => chat, closeChat: async () => {}, changed: () => {}, devFolders: async () => [] } });
  const caller = { projectId: 'home', chatId: entry.chatId, role: 'orchestrator', orch: entry.id };
  const call = (name, args = {}, who = caller) => callTool(who, name, args).then(answer => answer.value);
  const user = { by: 'user' };
  return { root, file, rules, make, store, entry, inbox, route, caller, call, sent, events, told, user, tick: ms => { clock += ms; } };
}

test('rules are added, edited and removed with their limits, and survive a restart', async t => {
  const r = await rig(t);
  assert.deepEqual(r.rules.brief(), { rev: 0, count: 0 });
  assert.equal(r.rules.text(), '', 'no rules yet: nothing is added to a prompt');
  const first = await r.rules.change({ op: 'add', text: '  haiku  와\n sonnet 은 high  ' }, r.user);
  assert.equal(first.rev, 1);
  assert.equal(r.rules.read().rules[0].text, 'haiku 와 sonnet 은 high', 'plain text: spaces and line breaks are folded');
  const id = r.rules.read().rules[0].id;
  await assert.rejects(r.rules.change({ op: 'add', text: 'HAIKU 와 sonnet 은 HIGH' }, r.user), { code: 'DUPLICATE' });
  await assert.rejects(r.rules.change({ op: 'add', text: '' }, r.user), { code: 'INVALID_INPUT' });
  await assert.rejects(r.rules.change({ op: 'add', text: 'x'.repeat(RULES.chars + 1) }, r.user), { code: 'INVALID_INPUT' });
  await assert.rejects(r.rules.change({ op: 'add', text: 'a\0b' }, r.user), { code: 'INVALID_INPUT' });
  await assert.rejects(r.rules.change({ op: 'edit', rule: 'nope', text: '가' }, r.user), { code: 'NOT_FOUND' });
  await assert.rejects(r.rules.change({ op: 'edit', rule: id, text: 'haiku 와 sonnet 은 high' }, r.user), { code: 'INVALID_INPUT' }, 'the same text is no change');
  await assert.rejects(r.rules.change({ op: 'explode' }, r.user), { code: 'INVALID_INPUT' });
  await r.rules.change({ op: 'edit', rule: id, text: 'opus 는 xhigh' }, r.user);
  assert.deepEqual(r.rules.brief(), { rev: 2, count: 1 });

  // A restart reads the file back, with the history.
  const again = r.make();
  assert.deepEqual(again.read(), r.rules.read());
  assert.equal(again.view().history.length, 2);
  assert.equal((JSON.parse(await fs.readFile(r.file, 'utf8'))).rev, 2);
  await again.change({ op: 'remove', rule: id }, r.user);
  assert.deepEqual(again.read().rules, []);
  assert.match(again.text(), /rev 3\)\n[^\n]*\n\(none now\)$/, 'a prompt still says the revision once rules existed');

  // The limits: how many, and how many characters in all.
  const full = await rig(t);
  for (let i = 0; i < RULES.items; i++) await full.rules.change({ op: 'add', text: `규칙 ${i}` }, full.user);
  await assert.rejects(full.rules.change({ op: 'add', text: '하나 더' }, full.user), { code: 'RULES_FULL' });
  await assert.rejects(full.call('rule_propose', { op: 'add', text: '하나 더', reason: '사용자가 말함' }), { code: 'RULES_FULL' }, 'an orchestrator is told right away, before a card is made');
  const big = await rig(t);
  for (let i = 0; i < 9; i++) await big.rules.change({ op: 'add', text: `${i}`.repeat(RULES.chars) }, big.user);
  await big.rules.change({ op: 'add', text: '가'.repeat(250) }, big.user);
  const small = await big.rules.change({ op: 'add', text: '나'.repeat(40) }, big.user);
  await assert.rejects(big.rules.change({ op: 'add', text: '넘치는 규칙입니다 넘치는 규칙입니다' }, big.user), { code: 'RULES_FULL' });
  await assert.rejects(big.rules.change({ op: 'edit', rule: small.rule, text: '나'.repeat(60) }, big.user), { code: 'RULES_FULL' });
  await big.rules.change({ op: 'edit', rule: small.rule, text: '나'.repeat(50) }, big.user);
});

test('a change is taken back on its own: blocked, with a reason, only while a later change of the same rule is in the way', async t => {
  const r = await rig(t);
  const a = await r.rules.change({ op: 'add', text: '규칙 A' }, r.user), b = await r.rules.change({ op: 'add', text: '규칙 B' }, r.user);
  const editA = await r.rules.change({ op: 'edit', rule: a.rule, text: '규칙 A 둘째' }, { by: 'orchestrator', orch: '오케', reason: '사용자가 말함' });
  const editB = await r.rules.change({ op: 'edit', rule: b.rule, text: '규칙 B 둘째' }, { by: 'orchestrator', orch: '다른 오케' });
  const editA2 = await r.rules.change({ op: 'edit', rule: a.rule, text: '규칙 A 셋째' }, r.user);
  const history = () => Object.fromEntries(r.rules.view().history.map(item => [item.id, item]));
  // The first edit of A has a later edit of A on top: blocked, and the reason names who made that one.
  assert.match(history()[editA.entry].blocked, /이후의 변경\(사용자의 수정\)이 같은 규칙을 바꿔서 되돌릴 수 없습니다/);
  await assert.rejects(r.rules.revert(editA.entry), { code: 'CONFLICT' });
  assert.equal(history()[editB.entry].blocked, undefined, 'a change of another rule is never in the way');
  assert.equal(history()[a.entry].blocked !== undefined, true);
  // Not the last card pressed, but nothing came after it on its rule: it goes back, and nothing else does.
  await r.rules.revert(editB.entry);
  assert.deepEqual(r.rules.read().rules.map(rule => rule.text), ['규칙 A 셋째', '규칙 B']);
  assert.equal(history()[editB.entry].state, 'reverted');
  await assert.rejects(r.rules.revert(editB.entry), { code: 'CONFLICT' }, 'once');
  // Back in order: the later edit first, then the earlier one is free.
  await r.rules.revert(editA2.entry);
  assert.equal(history()[editA.entry].blocked, undefined);
  await r.rules.revert(editA.entry);
  assert.deepEqual(r.rules.read().rules.map(rule => rule.text), ['규칙 A', '규칙 B']);
  // The history stays: three reverted, the rest applied.
  assert.deepEqual(r.rules.view().history.map(item => item.state).sort(), ['applied', 'applied', 'reverted', 'reverted', 'reverted']);
  // A new change after a take-back is a change on the restored rule, and the reverted one stays reverted.
  const again = await r.rules.change({ op: 'edit', rule: a.rule, text: '규칙 A 다시' }, r.user);
  await assert.rejects(r.rules.revert(editA.entry), { code: 'CONFLICT' });
  await r.rules.revert(again.entry);
  // An add is taken back by removing the rule, unless something changed it since; a removal by putting it back where it was.
  const gone = await r.rules.change({ op: 'remove', rule: a.rule }, r.user);
  assert.deepEqual(r.rules.read().rules.map(rule => rule.text), ['규칙 B']);
  await assert.rejects(r.rules.revert(a.entry), { code: 'CONFLICT' }, 'its add has the removal above it');
  await r.rules.revert(gone.entry);
  assert.deepEqual(r.rules.read().rules.map(rule => [rule.id, rule.text]), [[a.rule, '규칙 A'], [b.rule, '규칙 B']], 'same id, same place');
  await r.rules.revert(b.entry);
  assert.deepEqual(r.rules.read().rules.map(rule => rule.text), ['규칙 A']);
  assert.equal((await r.make().view()).history.find(item => item.id === b.entry).state, 'reverted', 'kept on disk');
});

test('taking back a removal or an edit does not exceed what the rules may hold', async t => {
  const r = await rig(t);
  const kept = await r.rules.change({ op: 'add', text: '지울 규칙' }, r.user);
  const removed = await r.rules.change({ op: 'remove', rule: kept.rule }, r.user);
  for (let i = 0; i < RULES.items; i++) await r.rules.change({ op: 'add', text: `채움 ${i}` }, r.user);
  assert.match(r.rules.view().history.find(item => item.id === removed.entry).blocked, /가득 차서/);
  await assert.rejects(r.rules.revert(removed.entry), { code: 'CONFLICT' });
});

test('rule_propose makes a card the user can apply or refuse, and nothing changes before they do', async t => {
  const r = await rig(t);
  assert.ok(toolsFor('orchestrator').some(tool => tool.name === 'rule_propose') && toolsFor('orchestrator').some(tool => tool.name === 'rules_read'));
  assert.ok(!toolsFor('runner').some(tool => /^rule/.test(tool.name)), 'a runner never touches the rules');
  assert.ok(!toolsFor('orchestrator').some(tool => /rule_(write|set|edit|remove)/.test(tool.name)), 'an orchestrator has no tool that writes them');
  await assert.rejects(r.call('rule_propose', { op: 'add', reason: '사유' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.call('rule_propose', { op: 'add', text: '규칙' }), { code: 'INVALID_INPUT' }, 'a reason is needed');
  await assert.rejects(r.call('rule_propose', { op: 'edit', rule: 'nope', text: '규칙', reason: '사유' }), { code: 'NOT_FOUND' });
  const asked = await r.call('rule_propose', { op: 'add', text: 'haiku 는 high', reason: '사용자가 haiku 는 high 로 하라고 함' });
  assert.equal((await r.call('rule_propose', { op: 'add', text: 'haiku 는 high', reason: '다시' })).ask, asked.ask, 'twice: one card');
  assert.deepEqual(r.rules.brief(), { rev: 0, count: 0 }, 'a proposal changes nothing');
  assert.deepEqual(r.events.map(event => [event.kind, event.reason, event.detail]), [['needs', 'rule', 'haiku 는 high']]);
  assert.equal(orchNotice(r.events[0]).title, '오케 - 규칙 변경 제안');
  const card = (await r.inbox.list(r.entry.id)).asks[0];
  assert.deepEqual([card.kind, card.rule, card.question], ['rule', { op: 'add', id: '', text: 'haiku 는 high', before: '' }, '사용자가 haiku 는 high 로 하라고 함']);
  assert.equal(await r.inbox.count(r.entry.id), 1);

  // Refused: nothing changes, and the orchestrator is told not to ask again.
  await assert.rejects(r.inbox.answer(r.entry.id, card.id, ['maybe']), { code: 'INVALID_INPUT' });
  await r.inbox.answer(r.entry.id, card.id, ['deny']);
  assert.deepEqual(r.rules.brief(), { rev: 0, count: 0 });
  assert.match(r.sent.at(-1).text, /May I change your standing rules \(add "haiku 는 high"\)[\s\S]*No, the user did not accept/);

  // Applied by the user's click: the rule is there, the change is in the history, and the orchestrator hears it as the user's own message.
  const second = await r.call('rule_propose', { op: 'add', text: 'sonnet 과 opus 는 xhigh', reason: '사용자가 정함' });
  await r.inbox.answer(r.entry.id, second.ask, ['allow']);
  assert.deepEqual(r.rules.read().rules.map(rule => rule.text), ['sonnet 과 opus 는 xhigh']);
  assert.match(r.sent.at(-1).text, /Yes\. ADE applied it: the standing rules are now rev 1/);
  const entry = r.rules.view().history[0];
  assert.deepEqual([entry.by, entry.orch, entry.reason, entry.state], ['orchestrator', '오케', '사용자가 정함', 'applied']);
  const ledger = await r.store.ledger(r.entry.id);
  assert.equal(ledger.asks.find(item => item.id === second.ask).entry, entry.id, 'the card remembers its own change');

  // An edit card shows what the rule says now; if the rule is gone when the user applies it, nothing is applied and the card stays.
  const id = r.rules.read().rules[0].id;
  const edit = await r.call('rule_propose', { op: 'edit', rule: id, text: 'sonnet 은 xhigh', reason: '정정' });
  assert.equal((await r.inbox.list(r.entry.id)).asks[0].rule.before, 'sonnet 과 opus 는 xhigh');
  await r.rules.change({ op: 'remove', rule: id }, r.user);
  await assert.rejects(r.inbox.answer(r.entry.id, edit.ask, ['allow']), { code: 'NOT_FOUND' });
  assert.equal((await r.inbox.list(r.entry.id)).asks.length, 1, 'still open: the user decides what to do with it');
  await r.inbox.dismiss(r.entry.id, edit.ask);
  assert.match(r.sent.at(-1).text, /closed your question/);
  assert.equal(r.rules.brief().rev, 2);
});

test('the window reads, edits and takes back the rules; an agent\'s plugin session cannot', async t => {
  const r = await rig(t);
  assert.deepEqual((await r.route('orch/rules', {})).rules, []);
  const added = await r.route('orch/rules/set', { op: 'add', text: '보고는 한 줄로' });
  assert.deepEqual([added.rev, added.rules.length, r.told.length], [1, 1, 1], 'every window is told');
  await assert.rejects(r.route('orch/rules/set', { op: 'add', text: '' }), { code: 'INVALID_INPUT' });
  await assert.rejects(r.route('orch/rules/set', { op: 'zap' }), { code: 'INVALID_INPUT' });
  const edited = await r.route('orch/rules/set', { op: 'edit', rule: added.rules[0].id, text: '보고는 두 줄로' });
  assert.equal(edited.history[0].by, 'user');
  const blocked = edited.history.find(item => item.op === 'add');
  assert.ok(blocked.blocked);
  await assert.rejects(r.route('orch/rules/revert', { entry: blocked.id }), { code: 'CONFLICT' });
  const back = await r.route('orch/rules/revert', { entry: edited.history[0].id });
  assert.equal(back.rules[0].text, '보고는 한 줄로');
  await assert.rejects(r.route('orch/rules/revert', { entry: 'none' }), { code: 'NOT_FOUND' });
  for (const action of ['orch/rules', 'orch/rules/set', 'orch/rules/revert']) await assert.rejects(r.route(action, { op: 'add', text: 'x' }, 'example'), { code: 'FORBIDDEN' }, action);
  assert.ok((await r.route('orch/rules', {}, DEVICE)).rules.length, 'a device is the user\'s own');
});

test('every orchestrator\'s prompt ends with the rules as they are when its chat starts; a runner\'s never does', async t => {
  const r = await rig(t);
  setStandingRules(() => r.rules.text());
  const before = chatPrompt(false, false, 'claude', false, false, false, 'tag1', 'orchestrator');
  assert.ok(before.includes(ORCHESTRATOR_PROMPT) && !before.includes('standing rules (rev'), 'no rules: the static part only');
  await r.rules.change({ op: 'add', text: '러너의 모델은 일에 맞게' }, r.user);
  const after = chatPrompt(false, false, 'claude', false, false, false, 'tag1', 'orchestrator');
  assert.match(after, /# The user's standing rules \(rev 1\)\nThese are the user's own[^\n]*\n- \[\w{6}\] 러너의 모델은 일에 맞게\n/);
  assert.ok(after.indexOf(ORCHESTRATOR_PROMPT) < after.indexOf('# The user\'s standing rules (rev'));
  assert.ok(/ADE's own notices about your runners/.test(after.slice(after.indexOf('standing rules (rev'))), 'the notice tag rule still closes it');
  const without = chatPrompt(false, false, 'codex', false, false, false, 'tag1', 'runner');
  assert.ok(!without.includes('standing rules (rev'));
  // The text of the instructions fits the tools it has: rules go to rule_propose, never to a memory folder it cannot write.
  assert.match(ORCHESTRATOR_PROMPT, /rule_propose/);
  assert.match(ORCHESTRATOR_PROMPT, /do not try to write notes to a memory folder/);
  assert.ok(!/Write tool|memory\/|`Write`/.test(ORCHESTRATOR_PROMPT));
});

test('the rules in a start prompt stay small: at most the limit, whatever the user wrote', async t => {
  const r = await rig(t);
  setStandingRules(() => r.rules.text());
  for (let i = 0; i < RULES.total / RULES.chars; i++) await r.rules.change({ op: 'add', text: `${i}`.repeat(RULES.chars) }, r.user);
  const added = chatPrompt(false, false, 'claude', false, false, false, undefined, 'orchestrator').length - ORCHESTRATOR_PROMPT.length;
  assert.ok(added < RULES.total + 500, `${added} characters added`);
});
