// Things the web UI sends or receives that the v1 workspace contract used to drop silently, so a phone (reaching the PC through the remote plugin)
// saw a different app from the desktop window: the turn's change card, file Rewind, the live cost, the orchestration context mode, the scheduler's
// result actions. Each case here failed before the contract learned the field.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pluginApi } from '../apps/plugin-api/active.js';
import { builtinWorkspaceRequest } from '../apps/local-server/src/chat-worktree-routes.js';
import { DEVICE } from '../apps/local-server/src/device-role.js';

const { workspace } = pluginApi.get(1);
const chatEvent = event => workspace.event({ type: 'chat/event', id: 'c', event })?.event;

test('the turn change card and the file Rewind lines reach a device, without internal fields', () => {
  const card = chatEvent({ kind: 'turn_changes', seq: 4, at: 1, chat: 'c', uuid: 'u', messageId: 'm', top: 'a'.repeat(40), to: 'b'.repeat(40), from: 'c'.repeat(40), count: 1, add: 2, del: 1,
    files: [{ path: 'a.txt', status: 'M', add: 2, del: 1, secret: 'x' }], hidden: true });
  assert.deepEqual(card.files, [{ path: 'a.txt', status: 'M', add: 2, del: 1 }]);
  assert.equal(card.count, 1); assert.equal(card.to, 'b'.repeat(40)); assert.equal(card.hidden, undefined);
  const line = chatEvent({ kind: 'file_rewind', seq: 5, restored: ['a.txt'], restoredMore: 0, removed: [], removedMore: 0, failed: [{ path: 'b', message: 'no', extra: 1 }], failedCount: 1, skipped: [], safety: 'x' });
  assert.deepEqual(line.failed, [{ path: 'b', message: 'no' }]);
  assert.equal(line.safety, undefined);
  assert.equal(chatEvent({ kind: 'rewind', uuid: 'u', files: true }).files, true);
});

test('a rewind that restores files keeps `files` on its way to the PC', () => {
  assert.deepEqual(workspace.request('chat/rewind', { id: 'c', uuid: 'u', files: true, projectId: 'p' }), { projectId: 'p', id: 'c', uuid: 'u', files: true });
});

test('chat state keeps the live cost, the handoff mark, the worktree spinner and the orchestration group', () => {
  const state = workspace.event({ type: 'chat/state', id: 'c', state: { status: 'working', liveCostUsd: 0.5, handoff: true, worktreeStarting: true, adopted: true, orch: 'o',
    group: { costUsd: 1, runners: 2, tokens: { input: 1, output: 2, cacheRead: 3, cacheCreate: 4, x: 1 }, models: [{ agent: 'claude', model: 'm', tokens: { input: 1, output: 1, cacheRead: 0, cacheCreate: 0 }, costUsd: 1, chats: 1, extra: 1 }], extra: 1 }, internal: 1 } }).state;
  assert.equal(state.liveCostUsd, 0.5); assert.equal(state.handoff, true); assert.equal(state.worktreeStarting, true); assert.equal(state.adopted, true); assert.equal(state.orch, 'o');
  assert.equal(state.group.extra, undefined); assert.equal(state.group.tokens.x, undefined); assert.equal(state.group.models[0].extra, undefined); assert.equal(state.internal, undefined);
});

test('chat state keeps the cost split at /clear', () => {
  const { state } = workspace.event({ type: 'chat/state', id: 'c', state: { costSessions: { previous: 2, session: 1, fresh: true, extra: 1 } } });
  assert.deepEqual(state.costSessions, { previous: 2, session: 1, fresh: true });
});

test('the orchestration context mode, the worktree guide and the usage turn pair are kept', () => {
  assert.deepEqual(workspace.request('orch/project/prefs', { id: 'o', project: 'p', contextMode: 'full' }), { id: 'o', project: 'p', contextMode: 'full' });
  assert.equal(workspace.request('chat/send', { id: 'c', text: 't', worktreeGuide: true }).worktreeGuide, true);
  assert.deepEqual(workspace.request('usage/k', { key: 'k', usd: 1, dUtil: 2, id: 'c', from: 1, to: 2 }), { key: 'k', usd: 1, dUtil: 2, id: 'c', from: 1, to: 2 });
});

test('the scheduler\'s old result actions are gone for the remote plugin too', () => {
  for (const action of ['sched/act', 'sched/seen', 'sched/suggest/check', 'sched/suggest/dismiss']) assert.equal(builtinWorkspaceRequest(DEVICE, action, { id: 'c' }), null, action);
});

test('the settings the chat and the file tree read reach a device from the PC', () => {
  const settings = workspace.result('app/state', { version: 1, openProjects: [], settings: { worktreeGuide: true, treeGitColors: false, chatKoreanSlash: true, chatPasteRefs: true, chatFileChipLabel: 'name', schedRepeatSuggest: false, tmuxPrefix: 'x' } }).settings;
  assert.deepEqual(settings, { worktreeGuide: true, treeGitColors: false, chatKoreanSlash: true, chatPasteRefs: true, chatFileChipLabel: 'name' });
});

test('a device sees the worktree setup question and the setup run, so the chat does not wait for a yes nobody can give', () => {
  const ask = chatEvent({ kind: 'worktree', phase: 'setup-ask', requestId: 'r1', commands: ['pnpm i', 'pnpm build'], file: '.ade/worktree.json', changed: true, secret: 'x' });
  assert.deepEqual({ ...ask, seq: undefined, at: undefined }, { kind: 'worktree', phase: 'setup-ask', requestId: 'r1', commands: ['pnpm i', 'pnpm build'], file: '.ade/worktree.json', changed: true, seq: undefined, at: undefined });
  assert.equal(chatEvent({ kind: 'worktree', phase: 'setup-answer', requestId: 'r1', choice: 'remember' }).choice, 'remember');
  const made = chatEvent({ kind: 'worktree', phase: 'create', path: '/w', branch: 'b', base: 'main', by: 'user', entered: true, copied: 2, copySkipped: 1, copyError: 'x' });
  assert.equal(made.copied, 2); assert.equal(made.copySkipped, 1); assert.equal(made.entered, true); assert.equal(made.copyError, 'x');
  assert.equal(chatEvent({ kind: 'worktree', phase: 'setup', branch: 'b', status: 'timeout', exitCode: 1, error: 'e' }).status, 'timeout');
  assert.equal(chatEvent({ kind: 'shell', phase: 'start', id: 's', command: 'pnpm i', cwd: '/w', shell: 'sh', setup: true }).setup, true);
});

test('the project default for new chat worktrees reaches the PC with only its value', () => {
  assert.deepEqual(workspace.request('chat/worktree/default', { projectId: 'p', value: 'always', extra: 1 }), { projectId: 'p', value: 'always' });
  assert.deepEqual(workspace.request('chat/worktree/default', { projectId: 'p' }), { projectId: 'p' });
});

test('the plan limit card, the next-message guess and the search inside conversations work from a device', () => {
  assert.deepEqual(workspace.request('chat/limit-resume', { id: 'c', on: true, now: false, extra: 1 }), { id: 'c', on: true, now: false });
  assert.deepEqual(workspace.request('chat/search', { agent: 'claude', query: 'q', exclude: 'c', budgetMs: 9 }), { agent: 'claude', query: 'q', exclude: 'c' });
  const found = workspace.result('chat/search', { results: [{ id: 'c', sessionId: 's', title: 't', createdAt: 1, updatedAt: 2, model: 'm', by: 'user', snippet: 'x', file: '/secret' }], partial: false, extra: 1 });
  assert.deepEqual(found, { results: [{ id: 'c', sessionId: 's', title: 't', createdAt: 1, updatedAt: 2, model: 'm', by: 'user', snippet: 'x' }], partial: false });
  const settings = { promptSuggestions: false, limitResume: true, keepAwake: false };
  assert.deepEqual(workspace.result('app/state', { version: 1, openProjects: [], settings }).settings, settings);
});

test('the desk (Orchestrator V2) works from a device: every request its screen makes is in the contract, with only its own fields', () => {
  const used = new Set(readdirSync(new URL('../apps/web/src/desk/', import.meta.url)).flatMap(name => [...readFileSync(new URL(`../apps/web/src/desk/${name}`, import.meta.url), 'utf8').matchAll(/'(desk\/[a-z0-9/]+)'/g)].map(found => found[1])));
  used.delete('desk/changed'); // an event
  assert.ok(used.has('desk/state') && used.has('desk/send'));
  for (const action of used) assert.ok(workspace.request(action, {}), action);
  assert.deepEqual(workspace.request('desk/send', { text: 't', to: { chatId: 'c', secret: 1 }, kind: 'fix', images: [], previews: [], extra: 1 }), { text: 't', to: { chatId: 'c' }, kind: 'fix', images: [], previews: [] });
  assert.deepEqual(workspace.event({ type: 'desk/changed', needs: 1, news: true, extra: 1 }), { type: 'desk/changed', needs: 1, news: true });
});
