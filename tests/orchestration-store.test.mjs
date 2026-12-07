// The orchestration mode's settings and what ADE keeps about each orchestrator (docs/ORCHESTRATOR.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { COMPACT_WINDOW, LIMITS, ORCH_DEFAULTS, effective, folderList, orchConfig, orchestrationSettings, patchConfig, validOrchestrationSettings } from '../apps/local-server/src/orchestration/settings.js';
import { createOrchStore, emptyLedger } from '../apps/local-server/src/orchestration/store.js';
import { validateAppState, patchSettings, SETTINGS_LOCKED } from '../apps/local-server/src/ui-state.js';

const abs = (...parts) => path.join(path.parse(os.tmpdir()).root, ...parts);

test('the settings are cleaned to a whole shape; nothing is allowed that the user did not turn on', () => {
  const clean = orchestrationSettings(undefined);
  assert.deepEqual(clean, { ...ORCH_DEFAULTS, devFolders: [], commit: { policy: 'push', prBase: '', note: '' } });
  assert.deepEqual([clean.compact.window, clean.compact.idle, clean.runners.maxActive, clean.runners.keepDays], [COMPACT_WINDOW, true, 4, 7]);
  assert.deepEqual(clean.credit, {}, 'no account may spend credits by default');
  const odd = orchestrationSettings({ devFolders: ['relative', abs('dev') + path.sep, abs('dev'), 7], commit: { policy: 'merge' }, compact: { window: 10, idle: 'no' }, runners: { maxActive: 999, keepDays: 0 },
    model: { agent: 'cursor', model: 'bad model!', effort: 'ultra' }, notify: { needs: false, extra: true }, credit: { claude: { main: { allow: 'yes', capUsd: 12.345 }, 'bad id!': { allow: true } }, other: { a: { allow: true } } }, stallMinutes: 1 });
  assert.deepEqual(odd.devFolders, [abs('dev')], 'absolute folders only, once each, no trailing separator');
  assert.deepEqual([odd.commit.policy, odd.compact, odd.runners], ['push', { window: LIMITS.compactMin, idle: true }, { maxActive: LIMITS.maxActive, keepDays: 1 }]);
  assert.deepEqual(odd.model, ORCH_DEFAULTS.model, 'an orchestrator never runs on Cursor');
  assert.deepEqual(odd.notify, { needs: false, done: true, failed: true, usage: true });
  assert.deepEqual(odd.credit, { claude: { main: { allow: false, capUsd: 12.35 } } }, 'only `allow: true` allows');
  assert.equal(orchestrationSettings({ compact: { window: 0 } }).compact.window, 0, '0 turns a runner\'s auto compact off');
  assert.equal(odd.stallMinutes, 2);
});

test('only a whole, clean value is saved, and an agent cannot change it', () => {
  assert.ok(validOrchestrationSettings(undefined));
  assert.ok(validOrchestrationSettings(orchestrationSettings({ devFolders: [abs('dev')], devFoldersSet: true, credit: { codex: { a1: { allow: true, capUsd: 20 } } } })));
  for (const bad of [{ extra: 1 }, { commit: { policy: 'pr' } }, { devFolders: ['relative'] }, { runners: { maxActive: 0, keepDays: 7 } }, { model: { agent: 'cursor', model: '', effort: 'high' } }, [], 'x', null])
    assert.ok(!validOrchestrationSettings(bad), JSON.stringify(bad));
  const state = { version: 1, openProjects: [], activeProjectId: '', settings: { appMode: 'orchestration', orchestrationLayout: 'columns', orchestrationChatWidth: 520, orchestration: orchestrationSettings() } };
  assert.deepEqual(validateAppState(state).settings.appMode, 'orchestration');
  assert.equal(validateAppState(state).settings.orchestrationChatWidth, 520);
  for (const settings of [{ appMode: 'other' }, { orchestrationLayout: 'grid' }, { orchestrationChatWidth: 100 }, { orchestrationChatWidth: 480.5 }, { orchestrationChatWidth: '480' }, { orchestration: { nope: true } }]) assert.throws(() => validateAppState({ ...state, settings }));
  assert.ok(SETTINGS_LOCKED.has('orchestration'));
  assert.throws(() => patchSettings({}, { orchestration: orchestrationSettings() }), 'the agent-facing settings change refuses it');
});

test('an orchestrator\'s own choices override the defaults only where it made one', () => {
  assert.deepEqual(orchConfig(undefined), { access: 'manual', projects: [], adeChats: 'coordinate' }, 'the narrow choices are the default: the user\'s projects only, ordinary chats only read');
  const config = orchConfig({ access: 'auto', projects: [abs('a'), abs('a'), 'b'], adeChats: 'delegate', commit: { policy: 'pr', prBase: 'develop' }, runners: { maxActive: 2 } });
  assert.deepEqual(config, { access: 'auto', projects: [abs('a')], adeChats: 'delegate', commit: { policy: 'pr', prBase: 'develop', note: '' }, runners: { maxActive: 2, keepDays: 7 } });
  const applied = effective({ commit: { policy: 'commit' }, runners: { maxActive: 8, keepDays: 30 } }, config);
  assert.deepEqual([applied.commit.policy, applied.runners.maxActive, applied.compact.window, applied.access], ['pr', 2, COMPACT_WINDOW, 'auto']);
  assert.deepEqual(effective({ commit: { policy: 'commit' } }, {}).commit.policy, 'commit');
  // A change from the window: known keys, `null` drops an override, a wrong value changes nothing.
  assert.deepEqual(patchConfig(config, { commit: null, access: 'manual' }), { access: 'manual', projects: [abs('a')], adeChats: 'delegate', runners: { maxActive: 2, keepDays: 7 } });
  for (const bad of [{ access: 'all' }, { adeChats: 'own' }, { projects: ['relative'] }, { projects: 'x' }, { commit: { policy: 'merge' } }, { model: 'opus' }, { role: 'admin' }, null, []]) assert.equal(patchConfig(config, bad), null, JSON.stringify(bad));
  assert.deepEqual(folderList([abs('x'), abs('x', 'y')], 1), [abs('x')]);
});

test('the store keeps the list, each orchestrator\'s choices and its ledger, and survives a restart', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1000, n = 0;
  const open = () => createOrchStore({ root, now: () => clock++, newId: () => `id-${String(++n).padStart(6, '0')}` });
  const store = open();
  assert.deepEqual(await store.list(), []);
  const first = await store.create({ title: '  메인\n작업  ', config: { access: 'auto' } }), second = await store.create({ agent: 'codex' });
  assert.deepEqual([first.title, first.agent, second.title, second.agent, first.order < second.order], ['메인 작업', 'claude', '오케스트레이터 2', 'codex', true]);
  assert.notEqual(first.id, first.chatId);
  assert.ok((await stat(store.homeDir(first.id))).isDirectory(), 'the folder its chat runs in');
  assert.equal((await store.byChat(second.chatId)).id, second.id);
  await assert.rejects(store.create({ agent: 'cursor' }), error => error.code === 'INVALID_INPUT');
  assert.deepEqual(await store.config(first.id), { access: 'auto', projects: [], adeChats: 'coordinate' });
  assert.equal((await store.setConfig(first.id, { adeChats: 'delegate' })).adeChats, 'delegate');
  await assert.rejects(store.setConfig(first.id, { access: 'everything' }), error => error.code === 'INVALID_INPUT');
  await assert.rejects(store.config('missing-id'), error => error.code === 'NOT_FOUND');

  assert.deepEqual(await store.ledger(first.id), emptyLedger());
  assert.equal(await store.mutate(first.id, ledger => { ledger.tasks.push({ id: 't1', title: 'x', status: 'active' }); return 'made'; }), 'made');
  await assert.rejects(store.mutate(first.id, ledger => { ledger.tasks.length = 0; throw new Error('no'); }), /no/);
  const ledger = await store.ledger(first.id);
  assert.deepEqual([ledger.rev, ledger.tasks.length], [1, 1], 'a failed change leaves the ledger as it was');
  await store.journal(first.id, { kind: 'decision', text: 'use a worktree' });
  await writeFile(path.join(root, 'o', first.id, 'journal.jsonl'), '{broken\n', { flag: 'a' });
  assert.deepEqual((await store.readJournal(first.id)).map(item => [item.kind, item.text]), [['decision', 'use a worktree']]);

  assert.equal((await store.update(first.id, { title: '다른 이름', order: 9 })).title, '다른 이름');
  await assert.rejects(store.update(first.id, { title: '   ' }), error => error.code === 'INVALID_INPUT');
  assert.deepEqual((await store.list()).map(item => item.id), [second.id, first.id], 'in the user\'s order');
  assert.ok((await store.update(second.id, { archived: true })).archivedAt);
  assert.equal('archivedAt' in await store.update(second.id, { archived: false }), false);

  // Another process' store (a restart) reads the same from disk; a broken entry in the list is skipped, not fatal.
  const listFile = path.join(root, 'index.json');
  await writeFile(listFile, JSON.stringify([...JSON.parse(await readFile(listFile, 'utf8')), { id: 'x', chatId: 'y', agent: 'claude' }, null]));
  const again = open();
  assert.deepEqual((await again.list()).map(item => [item.id, item.title]), [[second.id, '오케스트레이터 2'], [first.id, '다른 이름']]);
  assert.deepEqual([(await again.config(first.id)).adeChats, (await again.ledger(first.id)).tasks[0].id], ['delegate', 't1']);
  assert.ok(!(await readdir(path.join(root, 'o', first.id))).some(name => name.endsWith('.tmp')), 'no temporary file is left behind');

  await again.remove(first.id);
  assert.deepEqual((await again.list()).map(item => item.id), [second.id]);
  await assert.rejects(stat(path.join(root, 'o', first.id)), error => error.code === 'ENOENT');
  await assert.rejects(stat(again.homeDir(first.id)), error => error.code === 'ENOENT');
});

test('there is a cap on orchestrators; archived ones do not count', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-cap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createOrchStore({ root });
  const made = [];
  for (let i = 0; i < LIMITS.orchestrators; i++) made.push(await store.create({}));
  await assert.rejects(store.create({}), error => error.code === 'ORCH_LIMIT');
  await store.update(made[0].id, { archived: true });
  await store.create({});
  await assert.rejects(store.update(made[0].id, { archived: false }), error => error.code === 'ORCH_LIMIT', 'restoring one must fit too');
});

test('what the user has seen starts from its first read, and two marks sent at once both stay', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ade-orch-seen-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let clock = 1000;
  const store = createOrchStore({ root, now: () => clock });
  const { id } = await store.create({});
  clock = 2000;
  assert.deepEqual(await store.seen(id), { since: 2000, reports: {}, tasks: {} });
  clock = 3000;
  assert.equal((await store.seen(id)).since, 2000, 'kept, not made again');
  const add = (kind, key) => store.updateSeen(id, before => ({ ...before, [kind]: { ...before[kind], [key]: 1 } }));
  await Promise.all([add('tasks', 'a'), add('reports', 'r')]);
  assert.deepEqual(await store.seen(id), { since: 2000, reports: { r: 1 }, tasks: { a: 1 } });
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'o', id, 'seen.json'), 'utf8')), { since: 2000, reports: { r: 1 }, tasks: { a: 1 } });
  const same = await store.seen(id);
  assert.equal(await store.updateSeen(id, before => before), same, 'no change, nothing written');
});
