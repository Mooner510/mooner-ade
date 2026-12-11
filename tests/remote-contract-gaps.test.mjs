// Things the web UI sends or receives that the v1 workspace contract used to drop silently, so a phone (reaching the PC through the remote plugin)
// saw a different app from the desktop window: the turn's change card, file Rewind, the live cost, the orchestration context mode, the scheduler's
// result actions. Each case here failed before the contract learned the field.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pluginApi } from '../apps/plugin-api/active.js';
import { builtinWorkspaceRequest } from '../apps/local-server/src/chat-worktree-routes.js';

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

test('the orchestration context mode, the worktree guide and the usage turn pair are kept', () => {
  assert.deepEqual(workspace.request('orch/project/prefs', { id: 'o', project: 'p', contextMode: 'full' }), { id: 'o', project: 'p', contextMode: 'full' });
  assert.equal(workspace.request('chat/send', { id: 'c', text: 't', worktreeGuide: true }).worktreeGuide, true);
  assert.deepEqual(workspace.request('usage/k', { key: 'k', usd: 1, dUtil: 2, id: 'c', from: 1, to: 2 }), { key: 'k', usd: 1, dUtil: 2, id: 'c', from: 1, to: 2 });
});

test('the scheduler result actions are open to the remote plugin only', () => {
  assert.deepEqual(builtinWorkspaceRequest('mooner-remote', 'sched/act', { projectId: 'p', id: 'c', runId: 'r', index: 0, junk: 1 }), { projectId: 'p', id: 'c', runId: 'r', index: 0 });
  assert.deepEqual(builtinWorkspaceRequest('mooner-remote', 'sched/seen', { id: 'c' }), { id: 'c' });
  assert.deepEqual(builtinWorkspaceRequest('mooner-remote', 'sched/suggest/check', { root: '/r', commands: ['x'] }), { root: '/r', commands: ['x'] });
  assert.equal(builtinWorkspaceRequest('some-other-plugin', 'sched/act', { id: 'c' }), null);
});

test('the settings the chat and the file tree read reach a device from the PC', () => {
  const settings = workspace.result('app/state', { version: 1, openProjects: [], settings: { worktreeGuide: true, treeGitColors: false, chatKoreanSlash: true, chatPasteRefs: true, chatFileChipLabel: 'name', schedRepeatSuggest: false, tmuxPrefix: 'x' } }).settings;
  assert.deepEqual(settings, { worktreeGuide: true, treeGitColors: false, chatKoreanSlash: true, chatPasteRefs: true, chatFileChipLabel: 'name', schedRepeatSuggest: false });
});
